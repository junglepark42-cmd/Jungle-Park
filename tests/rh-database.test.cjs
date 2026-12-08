const {PGlite}=require('@electric-sql/pglite');const fs=require('fs');const assert=require('node:assert/strict');
(async()=>{const db=new PGlite();await db.exec(`create role anon;create role authenticated;
create table public.employes(id text primary key,nom text,pin text,is_manager boolean,contract text,ct text,since date,contract_end date,h_week numeric,h_month numeric,h_year numeric,h_mensuel jsonb);
create table public.planning(id text primary key,date date,emp_nom text,heure_debut text,heure_fin text,poste text,deployed boolean,created_at timestamptz);
create table public.conges(id text);create table public.indisponibilites(id text);create table public.mois_payes(id text);create table public.activity_log(id text);`);
const data={employees:[{id:'herve',nom:'Manager test',is_manager:true,contract:'SASU',ct:'CDI annualise',h_mensuel:{}},{id:'season',nom:'Salarié test',is_manager:false,contract:'CDD',ct:'Variable',since:'2026-10-01',h_mensuel:{2026:{10:100,11:100,12:100},2027:{1:100,2:100,3:50,4:50}}}],planning:[{id:'oct',date:'2026-10-15',emp_nom:'Salarié test',heure_debut:'09:00',heure_fin:'17:00',poste:'Accueil',deployed:true},{id:'nov',date:'2026-11-15',emp_nom:'Salarié test',heure_debut:'09:00',heure_fin:'17:00',poste:'Snack',deployed:false}]};
for(const e of data.employees)await db.query(`insert into employes values($1,$2,'1234',$3,$4,$5,$6,$7,$8,$9,$10,$11)`,[e.id,e.nom,e.is_manager,e.contract,e.ct,e.since,e.contract_end,e.h_week,e.h_month,e.h_year,e.h_mensuel]);
for(const p of data.planning)await db.query(`insert into planning values($1,$2,$3,$4,$5,$6,$7,$8)`,[p.id,p.date,p.emp_nom,p.heure_debut,p.heure_fin,p.poste,p.deployed,p.created_at]);
const before=JSON.stringify((await db.query('select * from planning order by id')).rows);const sql=fs.readFileSync(require('path').join(__dirname,'../sql/rh_contracts.sql'),'utf8');await db.exec(sql);console.log('Migration on copy: OK');await db.exec(sql);console.log('Second run: OK');
const after=JSON.stringify((await db.query('select id,date,emp_nom,heure_debut,heure_fin,poste,deployed,created_at from planning order by id')).rows);assert.equal(before,after);assert.equal((await db.query('select count(*)::int as n from rh_private.contracts')).rows[0].n,data.employees.length);console.log('Historical shifts unchanged; contracts without duplicates: OK');
const api=async(action,payload={},token=null)=>(await db.query('select public.rh_contract_api($1,$2,$3) as result',[action,payload,token])).rows[0].result;
await assert.rejects(()=>api('boot'));await assert.rejects(()=>api('login',{emp_id:'herve',pin:'wrong'}));
const token=(await api('login',{emp_id:'herve',pin:'1234'})).token;const boot=await api('boot',{},token);const c=boot.contracts.find(c=>c.emp_id==='season');
const payload={...c,mode:'seasonal',label:'Saison test',start_date:'2026-10-01',end_date:'2027-04-30',base_hours:600,confirmed:true};await api('save',payload,token);const detail=await api('detail',{id:c.id},token);assert.ok(detail.shifts.length>0);console.log('Season confirmation links October from existing rows: OK');
await assert.rejects(()=>api('save',{...payload,id:null},token));console.log('Overlapping contracts rejected: OK');
const past=detail.shifts.find(p=>p.date<'2026-11-01');await api('validate',{shift_id:past.id,minutes:300,note:'Rehearsal'},token);const validated=await api('detail',{id:c.id},token);assert.equal(validated.shifts.find(p=>p.id===past.id).actual.minutes,300);
await assert.rejects(()=>db.query('update planning set heure_fin=$1 where id=$2',['23:00',past.id]));await assert.rejects(()=>db.query('delete from planning where id=$1',[past.id]));console.log('Actual validation and protection: OK');
await api('archive',{emp_id:c.emp_id,archived:true},token);await assert.rejects(()=>api('login',{emp_id:c.emp_id,pin:'1234'}));await api('detail',{id:c.id},token);console.log('Archive blocks login and retains manager history: OK');
await db.exec(fs.readFileSync(require('path').join(__dirname,'../sql/rh_month_closure.sql'),'utf8'));
const close=async(actor,request,snapshot={employees:[]})=>(await db.query(
  "select rh_private.close_month('2026-10-01',$1,$2,$3) as revision",[actor,request,snapshot]
)).rows[0].revision;
const request='00000000-0000-0000-0000-000000000001';
await assert.rejects(()=>close('season',request),/réservé au gérant/);
assert.equal(await close('herve',request),1);
assert.equal(await close('herve',request),1);
await assert.rejects(()=>db.query("update planning set poste='Snack' where id='oct'"),/Mois clôturé/);
await assert.rejects(()=>db.query("update rh_private.actuals set minutes=360 where shift_id='oct'"),/Mois clôturé/);
await assert.rejects(()=>db.query("select rh_private.reopen_month('2026-10-01','herve','')"),/Motif/);
await db.query("select rh_private.reopen_month('2026-10-01','herve','Correction du récapitulatif')");
await db.query("update rh_private.actuals set minutes=360 where shift_id='oct'");
assert.equal(await close('herve','00000000-0000-0000-0000-000000000002'),2);
assert.equal((await db.query("select count(*)::int as n from rh_private.month_closures")).rows[0].n,2);
console.log('Month closure: idempotence, period protection, reopening and versions OK');
await db.exec(fs.readFileSync(require('path').join(__dirname,'../sql/rh_pointage.sql'),'utf8'));
const record=async(action,request)=>(await db.query(
  "select to_jsonb(rh_private.record_attendance('herve',$1,$2)) as result",[action,request]
)).rows[0].result;
const arrivalRequest='00000000-0000-0000-0000-000000000003';
const departureRequest='00000000-0000-0000-0000-000000000004';
const arrival=await record('arrival',arrivalRequest);
assert.equal((await record('arrival',arrivalRequest)).id,arrival.id);
await assert.rejects(()=>record('arrival',departureRequest),/déjà ouverte/);
const departure=await record('departure',departureRequest);
assert.equal((await record('departure',departureRequest)).original_departure,departure.original_departure);
await assert.rejects(()=>db.query(
  "select rh_private.correct_attendance($1,'herve',$2,$3,'')",
  [arrival.id,arrival.arrival,departure.departure]
),/Motif/);
await db.query(
  "select rh_private.correct_attendance($1,'herve',$2,$3,'Correction test')",
  [arrival.id,arrival.arrival,departure.departure]
);
assert.equal((await db.query('select count(*)::int as n from rh_private.attendance_changes')).rows[0].n,1);
await db.exec('set role anon');
await assert.rejects(()=>db.query('select * from rh_private.attendance'),/permission denied/);
await db.exec('reset role');
console.log('Attendance: duplicate requests, correction history and private access OK');
const absenceCreditSql=fs.readFileSync(require('path').join(__dirname,'../sql/rh_absence_credit.sql'),'utf8');
await db.exec(absenceCreditSql);
await db.exec(absenceCreditSql);
await db.exec(`
  insert into planning(id,date,emp_nom,heure_debut,heure_fin,poste) values
    ('absence-work','2026-11-18','Salarié test','10:00','17:00','Accueil'),
    ('absence-rest','2026-11-19','Salarié test','09:00','18:00','Absent - Maladie hors carence');
  update planning set poste='Absent - Maladie hors carence',heure_fin='18:00' where id='absence-work';
  update planning set heure_fin='19:00' where id='absence-work';
  update planning set rh_scheduled_absence_minutes=420 where id='absence-rest';
`);
assert.deepEqual((await db.query(
  "select rh_scheduled_absence_minutes as minutes from planning where id in ('absence-work','absence-rest') order by id"
)).rows,[{minutes:0},{minutes:420}]);
await db.exec(fs.readFileSync(require('path').join(__dirname,'../sql/rh_month_api.sql'),'utf8'));
const monthApi=async(action,payload={},session=token)=>(await db.query(
  'select public.rh_month_api($1,$2,$3) as result',[action,payload,session]
)).rows[0].result;
const month='2026-11-01';
const review=await monthApi('month_review',{month});
assert.equal(review.people.length,1);
assert.equal(review.people[0].shifts[0].work_minutes,480);
assert.equal(review.people[0].shifts.find(row=>row.id==='absence-work').credit_minutes,420);
assert.equal(review.people[0].shifts.find(row=>row.id==='absence-rest').credit_minutes,0);
const closePayload={month,revision:review.revision,request_id:'00000000-0000-0000-0000-000000000005'};
await assert.rejects(()=>monthApi('close_month',{...closePayload,retained:[]}),/incomplètes/);
assert.equal((await monthApi('month_status',{month})).closed,false);
assert.equal((await monthApi('close_month',{...closePayload,retained:[{shift_id:'nov',minutes:420}]})).closed,true);
const closedReview=await monthApi('month_review',{month});
assert.equal(closedReview.people[0].work_minutes,420);
assert.equal(closedReview.people[0].shifts[0].work_minutes,420);
assert.equal(closedReview.people[0].shifts.find(row=>row.id==='absence-work').credit_minutes,420);
assert.equal(closedReview.people[0].shifts.find(row=>row.id==='absence-rest').credit_minutes,0);
const contractMonths=await monthApi('contract_months',{
  emp_id:'season',contract_id:c.id,from:'2026-11-01',to:'2027-04-30'
});
assert.equal(contractMonths.length,1);
assert.equal(contractMonths[0].shifts[0].work_minutes,420);
const withoutShifts=await monthApi('contract_months',{
  emp_id:'herve',from:'2026-11-01',to:'2026-11-30'
});
assert.deepEqual(withoutShifts,[{month:'2026-11-01',shifts:[]}]);
assert.equal((await monthApi('close_month',closePayload)).revision,1);
await db.exec("alter table public.planning enable row level security");
await db.exec(fs.readFileSync(require('path').join(__dirname,'../sql/rh_disable_app_rls.sql'),'utf8'));
await db.exec(fs.readFileSync(require('path').join(__dirname,'../sql/rh_disable_app_rls.sql'),'utf8'));
assert.equal((await db.query(
  "select count(*)::int as n from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','rh_private') and c.relrowsecurity"
)).rows[0].n,0);
await db.exec("insert into public.employes(id,nom,pin,is_manager) values('staff','Salarié actif','2345',false)");
const staffToken=(await api('login',{emp_id:'staff',pin:'2345'})).token;
await db.exec('set role anon');
await assert.rejects(()=>monthApi('month_review',{month},null),/Session expirée/);
await assert.rejects(()=>monthApi('month_review',{month},staffToken),/réservé au gérant/);
assert.deepEqual(await monthApi('my_attendance',{},staffToken),[]);
assert.equal((await monthApi('month_review',{month})).people[0].work_minutes,420);
await assert.rejects(()=>db.query('select * from rh_private.attendance'),/permission denied/);
await db.exec('reset role');
console.log('RH sans RLS : session requise, séparation gérant/salarié et tables RH privées vérifiées');
const october='2026-10-01';
await monthApi('reopen_month',{month:october,reason:'Test reprise du planning historique'});
await db.exec(`
  insert into planning(id,date,emp_nom,heure_debut,heure_fin,poste) values
    ('oct-extra','2026-10-25','Extra','11:00','19:00','Accueil'),
    ('oct-unknown','2026-10-25','Personne inconnue','11:00','12:00','Accueil');
`);
const historicalRequest='00000000-0000-0000-0000-000000000006';
const withUnknown=await monthApi('month_review',{month:october});
await assert.rejects(()=>monthApi('close_month',{month:october,revision:withUnknown.revision,
  request_id:historicalRequest,retained:[]}),/rattachés à un salarié/);
await db.exec("delete from planning where id='oct-unknown'");
const historical=await monthApi('month_review',{month:october});
await monthApi('close_month',{month:october,revision:historical.revision,request_id:historicalRequest,
  retained:[{shift_id:'oct',minutes:300},{shift_id:'oct-extra',minutes:480}]});
const closedHistorical=await monthApi('month_review',{month:october});
const extra=closedHistorical.people.find(person=>person.name==='Extra');
assert.equal(extra.emp_id,null);
assert.equal(extra.work_minutes,480);
assert.equal(closedHistorical.closed,true);
console.log('Octobre historique : créneau Extra conservé et salarié inconnu bloqué');
await db.close();})().catch(e=>{console.error(e);process.exit(1)});
