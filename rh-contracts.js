/* Seasonal contracts: independent from the existing CDI annualisation engine. */
var RH = {token:null, contracts:[], archived:[], details:{}, filter:'active', generation:0};
function rhEscape(v){return String(v==null?'':v).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
function rhMinutes(a,b){if(!a||!b)return 0;var x=a.split(':').map(Number),y=b.split(':').map(Number);return Math.max(0,(y[0]*60+y[1])-(x[0]*60+x[1]));}
function rhHours(n){return (n/60).toLocaleString('fr-FR',{maximumFractionDigits:2})+' h';}
function rhDayAdd(s,n){var d=new Date(s+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);}
function rhMonday(s){var d=new Date(s+'T12:00:00Z');return rhDayAdd(s,-((d.getUTCDay()+6)%7));}
function rhWeeks(c){if(!c.start_date||!c.end_date)return [];var out=[];for(var d=rhMonday(c.start_date);d<=c.end_date;d=rhDayAdd(d,7))out.push(d);return out;}
function rhCalculate(c,shifts,coverage,today){
 var base=c.base_hours==null?null:Math.round(Number(c.base_hours)*60),actual=0,past=0,future=0,pending=0,draft=0;
 shifts.forEach(function(s){var m=/absent/i.test(s.poste||'')?0:rhMinutes(s.heure_debut,s.heure_fin);if(s.actual){actual+=Number(s.actual.minutes);}else if(s.date<=today){past+=m;pending++;}else future+=m;if(!s.deployed)draft+=m;});
 var total=actual+past+future,max=base==null?null:base*(1+Number(c.extra_pct)/100),weeks=rhWeeks(c),missing=weeks.filter(function(w){return coverage.indexOf(w)<0;});
 var expected=null,targets=c.monthly_targets||{},cut=c.end_date&&today>c.end_date?c.end_date:today,known=true,sum=0;
 if(c.start_date&&c.end_date){for(var d=c.start_date;d<=cut;d=rhDayAdd(d,1)){var yy=d.slice(0,4),mm=Number(d.slice(5,7)),target=targets[yy]&&targets[yy][mm];if(target==null){known=false;break;}var monthStart=yy+'-'+String(mm).padStart(2,'0')+'-01',next=new Date(Date.UTC(Number(yy),mm,1)).toISOString().slice(0,10),monthEnd=rhDayAdd(next,-1),from=c.start_date>monthStart?c.start_date:monthStart,to=c.end_date<monthEnd?c.end_date:monthEnd;var days=Math.round((new Date(to+'T12:00Z')-new Date(from+'T12:00Z'))/86400000)+1;sum+=Number(target)*60/days;}if(known)expected=sum;}
 return {base:base,max:max,actual:actual,past:past,future:future,total:total,pending:pending,draft:draft,missing:missing,expected:expected,atDate:actual+past,diff:expected==null?null:actual+past-expected,remaining:base==null?null:Math.max(0,base-total),margin:max==null?null:max-total,excess:base==null?null:total-base,pct:base>0?(total-base)/base*100:null};
}
async function rhApi(action,payload){
 var r=await fetch(SUPA_URL+'/rest/v1/rpc/rh_contract_api',{method:'POST',headers:{apikey:SUPA_KEY,'Content-Type':'application/json'},body:JSON.stringify({action:action,payload:payload||{},session_token:RH.token})});
 var data=await r.json();if(!r.ok)throw new Error(data.message||'Erreur RH');return data;
}
async function rhLogin(id,pin){var r=await rhApi('login',{emp_id:id,pin:pin});RH.token=r.token;await rhLoad();}
async function rhLoad(){if(!RH.token||!CU||CU.role!=='gerant')return;var d=await rhApi('boot');RH.contracts=d.contracts;RH.archived=d.archived;RH.details={};RH.generation++;rhApplyCurrent();}
function rhLogout(){if(RH.token)rhApi('logout').catch(function(){});RH.token=null;RH.contracts=[];RH.details={};RH.archived=[];}
function rhCurrent(id,date){return RH.contracts.find(function(c){return c.emp_id===id&&c.confirmed&&date>=c.start_date&&(!c.end_date||date<=c.end_date);});}
function rhEffective(e,date){var id=Object.keys(EMP).find(function(k){return EMP[k]===e;});var c=rhCurrent(id,date);if(!c){var imported=RH.contracts.find(function(x){return x.emp_id===id&&x.source==='legacy_import';});var old=imported&&imported.legacy_snapshot;if(!old)return e;return Object.assign({},e,{contract:old.contract,ct:old.ct,since:old.since||'',contractEnd:old.contract_end,h_mensuel:old.h_mensuel||{},hW:old.h_week,hA:old.h_year,hM:old.h_month});}return Object.assign({},e,{contract:c.kind,ct:c.mode==='cdi'?'CDI annualise':c.mode==='seasonal'?'CDD saisonnier annualise':e.ct,since:c.start_date,contractEnd:c.end_date,h_mensuel:c.monthly_targets,hW:c.weekly_hours,hA:c.yearly_hours,hM:c.monthly_hours});}
function rhActive(e,date){var id=Object.keys(EMP).find(function(k){return EMP[k]===e;});if(!id)return null;var cs=RH.contracts.filter(function(c){return c.emp_id===id&&c.confirmed;});if(!cs.length||date<cs.map(function(c){return c.start_date;}).sort()[0])return null;return !!rhCurrent(id,date);}
function rhListFilter(id,from,to){var e=EMP[id],arch=RH.archived.indexOf(id)>=0,active=!arch&&isEmpActiveDuringRange(e,from,to);return RH.filter==='all'||(RH.filter==='archived'?arch||(!active&&(!e.since||e.since<=to)):RH.filter==='future'?!arch&&e.since>to:active);}
async function rhDetail(id,force){if(!force&&RH.details[id])return RH.details[id];var d=await rhApi('detail',{id:id});RH.details[id]=d;return d;}
function rhSummary(d){var c=d.contract;if(c.mode!=='seasonal')return '<span>Calcul '+(c.mode==='cdi'?'CDI existant':'historique')+' conservé</span>';var s=rhCalculate(c,d.shifts,d.coverage,tod()),color=s.margin!=null&&s.margin<0?'#c62828':s.margin!=null&&s.margin<60*10?'#b35d00':'#1a4a2e';return '<div style="color:'+color+'"><b>'+rhHours(s.total)+' / '+(s.base==null?'volume à renseigner':rhHours(s.base))+'</b><br>'+(s.pct==null?'':(s.pct>=0?'+':'')+s.pct.toFixed(1)+' % · ')+'Marge plafond : '+(s.margin==null?'—':rhHours(s.margin))+'<br><small>'+s.missing.length+' semaines à préparer · '+s.pending+' créneaux à valider</small></div>';}
function rhContractPanel(id){var e=EMP[id],cs=RH.contracts.filter(function(c){return c.emp_id===id;}),h='<div class="card"><div class="ctitle">Contrats et historique</div><p style="font-size:12px;margin-bottom:10px">Une fiche personne, plusieurs contrats. Les horaires antérieurs restent conservés.</p>';
 if(!RH.token)return h+'<p>Reconnectez-vous pour charger les contrats.</p></div>';
 cs.forEach(function(c){h+='<button class="vbtn" style="text-align:left;margin:6px 0;background:'+(c.confirmed?'#1a4a2e':'#795548')+'" onclick="rhOpenContract(\''+c.id+'\')">'+rhEscape(c.label)+'<br><small>'+rhEscape(c.start_date||'Début à renseigner')+' → '+rhEscape(c.end_date||'Fin non renseignée')+' · '+(c.closed_at?'Clôturé':!c.confirmed?'À vérifier':c.end_date&&c.end_date<tod()?'Terminé':'Confirmé')+'</small></button>';});
 h+='<button class="cnclbtn" onclick="rhPersonHistory(\''+id+'\')">Tout l’historique des plannings</button><button class="vbtn" onclick="rhNewContract(\''+id+'\')">+ Ajouter un contrat</button><button class="cnclbtn" onclick="rhArchive(\''+id+'\','+(RH.archived.indexOf(id)<0)+')">'+(RH.archived.indexOf(id)<0?'Archiver la personne et désactiver son accès':'Restaurer la fiche')+'</button></div>';return h;}
function rhRenderPanel(id){var host=document.getElementById('epContracts');if(host)host.innerHTML=rhContractPanel(id);}
function rhNewContract(empId){rhContractForm({emp_id:empId,kind:'CDD',mode:'seasonal',label:'Contrat saisonnier',extra_pct:25,monthly_targets:{},confirmed:false});}
async function rhOpenContract(id){try{var d=await rhDetail(id,true);rhContractForm(d.contract);await rhRenderContractDetail(d);}catch(e){showToast(e.message);}}
function rhField(label,id,type,value,step){return '<div class="fr"><label>'+label+'</label><input id="'+id+'" type="'+type+'" '+(step?'step="'+step+'"':'')+' value="'+rhEscape(value==null?'':value)+'"></div>';}
var RH_EDIT=null;
function rhContractForm(c){RH_EDIT=JSON.parse(JSON.stringify(c));var modal=document.getElementById('mRhContract');if(!modal){modal=document.createElement('div');modal.id='mRhContract';modal.className='mo';document.body.appendChild(modal);}var locked=!!c.closed_at;
 modal.innerHTML='<div class="ms rh-contract-sheet"><div class="rh-contract-closebar"><div class="mtitle">Contrat · '+rhEscape(EMP[c.emp_id].name)+'</div><button type="button" onclick="closeModal(\'mRhContract\')">Fermer</button></div><div id="rhContractForm"><fieldset '+(locked?'disabled':'')+' style="border:0">'+rhField('Intitulé','rhcLabel','text',c.label)+rhField('Type : CDD, CDI…','rhcKind','text',c.kind)+'<div class="fr"><label>Compteur</label><select id="rhcMode"><option value="legacy">Historique / autre</option><option value="seasonal">Saisonnier lissé</option><option value="cdi">CDI annualisé existant</option></select></div><div class="fg2">'+rhField('Début réel du contrat','rhcStart','date',c.start_date)+rhField('Fin réelle du contrat','rhcEnd','date',c.end_date)+'</div>'+rhField('Volume total de référence (saisonnier)','rhcBase','number',c.base_hours,'0.01')+'<div class="fg2">'+rhField('Base mensuelle payée','rhcMonth','number',c.monthly_hours,'0.01')+rhField('Plafond supplémentaire (%)','rhcExtra','number',c.extra_pct,'0.1')+'</div><div class="fg2">'+rhField('CDI : heures/semaine','rhcWeek','number',c.weekly_hours,'0.01')+rhField('CDI : quota annuel','rhcYear','number',c.yearly_hours,'0.01')+'</div><div style="font-size:12px;margin:8px 0">Objectifs par mois : répartition de la référence, indépendante du planning. Un champ vide reste inconnu. Aucun prorata automatique des mois incomplets.</div><div id="rhTargets"></div><button type="button" class="cnclbtn" onclick="rhBuildTargets(true)">Préparer les mois de la période</button><label><input id="rhcConfirmed" type="checkbox" '+(c.confirmed?'checked':'')+'> Dates, volume et rattachement historique vérifiés</label></fieldset>'+(locked?'': '<button class="vbtn" id="rhSaveContract" onclick="rhSaveContract()">Enregistrer le contrat</button>')+'</div><div id="rhContractDetail"></div></div>';
 document.getElementById('rhcMode').value=c.mode;rhBuildTargets(false);openModal('mRhContract');}
function rhBuildTargets(readCurrent){var c=RH_EDIT,targets=JSON.parse(JSON.stringify(c.monthly_targets||{}));if(readCurrent)document.querySelectorAll('[data-rh-month]').forEach(function(el){var a=el.dataset.rhMonth.split('-');targets[a[0]]=targets[a[0]]||{};if(el.value==='')delete targets[a[0]][Number(a[1])];else targets[a[0]][Number(a[1])]=Number(el.value);});var start=document.getElementById('rhcStart').value,end=document.getElementById('rhcEnd').value,keys=[];
 if(start&&end&&end>=start){var d=start.slice(0,7)+'-01';for(var i=0;d<=end&&i<120;i++){keys.push(d.slice(0,7));var dt=new Date(d+'T12:00Z');dt.setUTCMonth(dt.getUTCMonth()+1);d=dt.toISOString().slice(0,10);}}
 else Object.keys(targets).forEach(function(y){Object.keys(targets[y]).forEach(function(m){keys.push(y+'-'+String(m).padStart(2,'0'));});});
 document.getElementById('rhTargets').innerHTML=keys.map(function(k){var a=k.split('-'),v=targets[a[0]]&&targets[a[0]][Number(a[1])];return '<div class="fr"><label>'+k+'</label><input type="number" min="0" step="0.01" data-rh-month="'+k+'" value="'+(v==null?'':v)+'"></div>';}).join('');}
async function rhSaveContract(){var btn=document.getElementById('rhSaveContract');btn.disabled=true;try{var c=Object.assign({},RH_EDIT),get=function(id){return document.getElementById(id).value;};c.label=get('rhcLabel');c.kind=get('rhcKind');c.mode=get('rhcMode');c.start_date=get('rhcStart');c.end_date=get('rhcEnd');c.base_hours=get('rhcBase');c.monthly_hours=get('rhcMonth');c.weekly_hours=get('rhcWeek');c.yearly_hours=get('rhcYear');c.extra_pct=get('rhcExtra');c.confirmed=document.getElementById('rhcConfirmed').checked;c.monthly_targets=JSON.parse(JSON.stringify(c.monthly_targets||{}));document.querySelectorAll('[data-rh-month]').forEach(function(el){var a=el.dataset.rhMonth.split('-');c.monthly_targets[a[0]]=c.monthly_targets[a[0]]||{};if(el.value==='')delete c.monthly_targets[a[0]][Number(a[1])];else c.monthly_targets[a[0]][Number(a[1])]=Number(el.value);});
 if(c.confirmed&&c.mode==='seasonal'){var sum=0,missing=false;rhWeeks(c);var d=c.start_date.slice(0,7)+'-01';for(var i=0;d<=c.end_date&&i<120;i++){var y=d.slice(0,4),m=Number(d.slice(5,7)),v=c.monthly_targets[y]&&c.monthly_targets[y][m];if(v==null)missing=true;else sum+=Number(v);var dt=new Date(d+'T12:00Z');dt.setUTCMonth(dt.getUTCMonth()+1);d=dt.toISOString().slice(0,10);}if(missing||Math.abs(sum-Number(c.base_hours))>0.01)throw new Error('Les objectifs de tous les mois doivent totaliser le volume de référence.');}
 var saved=await rhApi('save',c);await rhLoad();rhRenderPanel(c.emp_id);invalidatePlanningCache();await rhOpenContract(saved.id);showToast('Contrat enregistré, historique conservé');}catch(e){showToast(e.message);}finally{btn.disabled=false;}}
async function rhRenderContractDetail(d){var host=document.getElementById('rhContractDetail');if(!host)return;var c=d.contract,s=rhCalculate(c,d.shifts,d.coverage,tod());var h='<div class="card" style="margin-top:14px"><div class="ctitle">Bilan de la période</div>'+rhSummary(d)+'<p>Réalisé validé : '+rhHours(s.actual)+'<br>Passé à valider : '+rhHours(s.past)+'<br>Planifié futur : '+rhHours(s.future)+'<br>Écart à date : '+(s.diff==null?'objectifs mensuels incomplets':rhHours(s.diff))+'<br>À affecter pour atteindre la référence : '+(s.remaining==null?'—':rhHours(s.remaining))+'</p><p style="font-size:12px">'+(s.missing.length?'Projection partielle : planning incomplet.':'Toutes les semaines sont marquées préparées.')+' Les brouillons sont inclus dans cette projection gérant. Les paiements ne réduisent pas le plafond.</p>'+(d.unassigned.length?'<p style="color:#b35d00">'+d.unassigned.length+' créneaux historiques sans contrat confirmé, conservés et exclus de ce compteur.</p>':'')+'<button class="cnclbtn" onclick="rhExport(\''+c.id+'\')">Exporter le détail CSV</button>'+(c.confirmed&&!c.closed_at&&c.end_date&&c.end_date<=tod()?'<button class="cnclbtn" onclick="rhClose(\''+c.id+'\')">Clôturer après validation de toutes les heures</button>':'')+'</div>';
 if(c.confirmed&&c.mode==='seasonal'){h+='<details><summary>Préparation des semaines</summary>';rhWeeks(c).forEach(function(w){h+='<label style="display:block;padding:8px"><input type="checkbox" '+(d.coverage.indexOf(w)>=0?'checked':'')+' '+(c.closed_at?'disabled':'')+' onchange="rhCoverage(\''+c.id+'\',\''+w+'\',this.checked)"> Semaine du '+w+' préparée (y compris repos volontaire)</label>';});h+='</details>';}
 h+='<details open><summary>Créneaux de la période</summary>';d.shifts.concat(d.unassigned).sort(function(a,b){return a.date.localeCompare(b.date);}).forEach(function(p){h+='<div style="padding:8px;border-bottom:1px solid #ddd">'+rhEscape(p.date)+' · '+rhEscape(p.heure_debut)+'–'+rhEscape(p.heure_fin)+' · '+rhEscape(p.poste)+'<br>'+(p.actual?'Validé : '+rhHours(p.actual.minutes):p.contract_id?'Planifié · '+(p.deployed?'publié':'brouillon'):'Historique non rattaché')+'</div>';});h+='</details>';host.innerHTML=h;}
async function rhCoverage(id,week,prepared){try{await rhApi('coverage',{id:id,week:week,prepared:prepared});await rhOpenContract(id);}catch(e){showToast(e.message);await rhOpenContract(id);}}
async function rhClose(id){if(!confirm('Clôturer ce contrat et figer son bilan ?'))return;try{await rhApi('close',{id:id});await rhLoad();await rhOpenContract(id);}catch(e){showToast(e.message);}}
async function rhArchive(id,archived){if(!confirm(archived?'Archiver cette personne ? Son historique reste consultable et son accès sera désactivé.':'Restaurer cette fiche ?'))return;try{await rhApi('archive',{emp_id:id,archived:archived});await rhLoad();renderEmpList();rhRenderPanel(id);showToast('Fiche mise à jour');}catch(e){showToast(e.message);}}
async function rhExport(id){try{var d=await rhDetail(id,true),s=rhCalculate(d.contract,d.shifts,d.coverage,tod()),rows=[['Contrat',d.contract.label],['Début',d.contract.start_date],['Fin',d.contract.end_date],['Référence heures',d.contract.base_hours],['Projection heures',s.total/60],['Plafond heures',s.max==null?'':s.max/60],[],['Date','Début prévu','Fin prévue','Poste','Statut','Heures validées','Motif']];d.shifts.concat(d.unassigned).sort(function(a,b){return a.date.localeCompare(b.date);}).forEach(function(p){rows.push([p.date,p.heure_debut,p.heure_fin,p.poste,p.actual?'Validé':p.contract_id?'Planifié':'Historique non rattaché',p.actual?p.actual.minutes/60:'',p.actual?p.actual.note:'']);});var csv='\uFEFF'+rows.map(function(r){return r.map(function(v){var t=String(v==null?'':v);if(/^[=+@-]/.test(t))t="'"+t;return '"'+t.replace(/"/g,'""')+'"';}).join(';');}).join('\r\n');var a=document.createElement('a'),url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));a.href=url;a.download='contrat-'+id+'.csv';a.click();setTimeout(function(){URL.revokeObjectURL(url);},1000);}catch(e){showToast(e.message);}}
async function rhPlanningCounters(){if(!CU||CU.role!=='gerant'||!RH.token)return;var host=document.getElementById('rhPlanningCounters');if(!host)return;var generation=RH.generation,nonce=host.dataset.render=String(Date.now())+Math.random(),date=document.getElementById('shiftDate')?document.getElementById('shiftDate').value:tod();var cs=RH.contracts.filter(function(c){return c.confirmed&&c.mode==='seasonal'&&!c.closed_at&&RH.archived.indexOf(c.emp_id)<0;});host.innerHTML=cs.length?'<small>Chargement des compteurs saisonniers…</small>':'<small>Contrats saisonniers : ouvrir la fiche RH pour vérifier les dates et activer le suivi. Les historiques existants sont conservés.</small>';try{var details=await Promise.all(cs.map(function(c){return rhDetail(c.id,true);}));if(generation!==RH.generation||host.dataset.render!==nonce)return;if(!details.length)return;host.innerHTML=details.map(function(d){return '<button style="text-align:left;padding:10px;border:1px solid #ddd;border-radius:10px;background:#fff;min-width:180px" onclick="rhOpenContract(\''+d.contract.id+'\')"><b>'+rhEscape(EMP[d.contract.emp_id].name)+'</b>'+rhSummary(d)+'</button>';}).join('');rhPaintCounters();}catch(e){host.textContent='Compteurs indisponibles : '+e.message;}}
async function rhShiftPreview(){var host=document.getElementById('rhShiftPreview');if(!host||!RH.token||!CU||CU.role!=='gerant')return;var req=host.dataset.req=String(Date.now())+Math.random();var name=document.getElementById('shiftEmp').value,date=document.getElementById('shiftDate').value,ids=Object.keys(EMP).filter(function(id){return EMP[id].name===name;});var c=ids.length===1?rhCurrent(ids[0],date):null;if(!c||c.mode!=='seasonal'){host.textContent='';return;}try{var d=await rhDetail(c.id,true),rows=d.shifts.slice(),sourceDay=ESHIFT_ORIG_DAY===null?CDI:ESHIFT_ORIG_DAY,old=ESIDX===null?null:(PD[sourceDay]||[])[ESIDX];if(old)rows=rows.filter(function(p){return p.id!==old.id;});rows.push({date:date,heure_debut:document.getElementById('shiftStart').value,heure_fin:document.getElementById('shiftEnd').value,poste:document.getElementById('shiftPoste').value});var s=rhCalculate(c,rows,d.coverage,tod());if(host.dataset.req!==req)return;host.innerHTML='<b>Après enregistrement</b><br>'+rhHours(s.total)+' / '+rhHours(s.base)+' · '+s.pct.toFixed(1)+' %<br>Marge avant plafond : '+rhHours(s.margin)+(s.margin<0?' · PLAFOND DÉPASSÉ':'')+'<br><small>Projection gérant, brouillons inclus · '+s.missing.length+' semaines à préparer</small>';}catch(e){if(host.dataset.req===req)host.textContent=e.message;}}
if(typeof module!=='undefined')module.exports={rhCalculate:rhCalculate,rhMinutes:rhMinutes,rhWeeks:rhWeeks,rhDashboardEntry:rhDashboardEntry};

async function rhPersonHistory(empId){try{var d=await rhApi('person_history',{emp_id:empId}),modal=document.getElementById('mRhHistory');if(!modal){modal=document.createElement('div');modal.id='mRhHistory';modal.className='mo';document.body.appendChild(modal);}modal.innerHTML='<div class="ms" style="max-height:92vh;overflow:auto"><div class="mh"></div><div class="mtitle">Tout l’historique · '+rhEscape(EMP[empId].name)+'</div><p>'+d.length+' créneaux conservés, tous contrats confondus</p>'+d.map(function(p){return '<div style="padding:8px;border-bottom:1px solid #ddd">'+rhEscape(p.date)+' · '+rhEscape(p.heure_debut)+'–'+rhEscape(p.heure_fin)+' · '+rhEscape(p.poste)+'<br><small>'+(p.contract_id?'Contrat rattaché':'Historique conservé · rattachement à compléter')+'</small></div>';}).join('')+'<button class="cnclbtn" onclick="closeModal(\'mRhHistory\')">Fermer</button></div>';openModal('mRhHistory');}catch(e){showToast(e.message);}}

function rhApplyCurrent(){Object.keys(EMP).forEach(function(id){var c=rhCurrent(id,tod());if(!c)return;var e=EMP[id];e.contract=c.kind;e.ct=c.mode==='cdi'?'CDI annualise':c.mode==='seasonal'?'CDD saisonnier annualise':e.ct;e.since=c.start_date;e.contractEnd=c.end_date;e.hW=c.weekly_hours;e.hA=c.yearly_hours;e.hM=c.monthly_hours;e.h_mensuel=c.monthly_targets;});}
function rhLockLegacyContractEditor(id){if(!RH.contracts.some(function(c){return c.emp_id===id&&c.confirmed;}))return;['ef-cont','ef-ht','ef-start','ef-end','ef-hw','ef-ha'].forEach(function(k){var el=document.getElementById(k);if(el)el.disabled=true;});var block=document.getElementById('monthly-hours-block');if(block)block.innerHTML='<p>Objectifs et conditions contractuelles : utilisez le bloc Contrats et historique.</p>';}

function rhCdiRows(rows,e){var ids=Object.keys(EMP).filter(function(k){return EMP[k].name===e.name;}),id=ids.length===1?ids[0]:null,confirmed=id&&RH.contracts.filter(function(c){return c.emp_id===id&&c.confirmed;});if(!confirmed||!confirmed.length)return rows;return rows.filter(function(p){return (!e.since||p.date>=e.since)&&(!e.contractEnd||p.date<=e.contractEnd)&&(!p.contract_id||confirmed.some(function(c){return c.id===p.contract_id&&c.mode==='cdi';}));});}

function rhPaintCounters(){if(!CU||CU.role!=='gerant')return;document.querySelectorAll('[data-rh-emp]').forEach(function(el){var cs=RH.contracts.filter(function(c){return c.emp_id===el.dataset.rhEmp&&c.mode==='seasonal'&&c.confirmed;});el.innerHTML=cs.map(function(c){var d=RH.details[c.id];return d?'<div style="font-size:10px;cursor:pointer;margin-top:5px" onclick="rhOpenContract(\''+c.id+'\')">'+rhSummary(d)+'</div>':'';}).join('');});}

function rhAnnualisationPeriod(date){
 var year=Number(date.slice(0,4))-(date.slice(5,7)<'11'?1:0);
 return year<2026?null:{start:year+'-11-01',end:(year+1)+'-10-31'};
}

function rhDashboardPeriod(contract,today){
 if(contract.mode!=='cdi')return {start:contract.start_date,end:contract.end_date};
 var cut=contract.end_date&&contract.end_date<today?contract.end_date:today;
 var period=rhAnnualisationPeriod(cut);
 if(!period)return null;
 return {
  start:contract.start_date&&contract.start_date>period.start?contract.start_date:period.start,
  end:contract.end_date&&contract.end_date<period.end?contract.end_date:period.end
 };
}

function rhDashboardCard(contract,today){
 var person=EMP[contract.emp_id],period=rhDashboardPeriod(contract,today);
 var quota=contract.mode==='cdi'?contract.yearly_hours:contract.base_hours;
 var panel=document.createElement('article');
 panel.className='card rh-contract-card';
 var title=document.createElement('div');
 title.className='ctitle';
 title.textContent=(person?person.name:contract.emp_id)+' · '+contract.kind;
 var dates=document.createElement('p');
 dates.className='rh-contract-period';
 dates.textContent=period?[period.start,period.end].filter(Boolean).map(jjmmaaaa).join(' → '):'Période antérieure au nouveau suivi';
 var target=document.createElement('p');
 target.textContent=quota==null?'Quota à renseigner':'Quota : '+rhHours(Number(quota)*60);
 var detail=document.createElement('button');
 detail.type='button';
 detail.className='cnclbtn';
 detail.textContent='Voir le contrat';
 detail.addEventListener('click',function(){rhOpenContract(contract.id);});
 var ledger=document.createElement('div');
 ledger.textContent='Chargement des compteurs…';
 panel.append(title,dates,target,ledger,detail);
 if(period&&period.start&&period.end)rhRenderContractLedger(ledger,contract,period,today);
 else ledger.textContent='Période à renseigner pour calculer les compteurs.';
 return panel;
}

function rhDashboardEntry(contract,person,archived,hasConfirmed,today){
 var legacy=contract.source==='legacy_import'&&!contract.confirmed&&!hasConfirmed;
 if(!contract.confirmed&&!legacy)return null;
 var dated=contract;
 if(legacy&&person){
  // The legacy import is a snapshot. Later changes are made on the employee file.
  dated=Object.assign({},contract,{
   start_date:person.since||contract.start_date,
   end_date:person.contractEnd===undefined?contract.end_date:person.contractEnd
  });
 }
 var historical=Boolean(archived||dated.closed_at||dated.end_date&&dated.end_date<today);
 if(!historical&&((!dated.start_date&&dated.mode!=='cdi')||dated.start_date>today))return null;
 return {contract:dated,historical:historical};
}

function rhRenderDashboard(){
 var host=document.getElementById('hview-contrats');
 if(!host)return;
 host.replaceChildren();
 if(!CU||CU.role!=='gerant'||!RH.token){
  host.textContent='Le suivi des contrats est disponible depuis un compte gérant.';
  return;
 }
 var today=tod();
 var current=[];
 var history=[];
 RH.contracts.forEach(function(contract){
  var archived=RH.archived.includes(contract.emp_id);
  var hasConfirmed=RH.contracts.some(function(other){
   return other.emp_id===contract.emp_id&&other.confirmed;
  });
  var entry=rhDashboardEntry(contract,EMP[contract.emp_id],archived,hasConfirmed,today);
  if(!entry)return;
  (entry.historical?history:current).push(entry.contract);
 });
 var heading=document.createElement('h2');
 heading.textContent='Contrats en cours';
 host.append(heading);
 if(current.length)current.forEach(function(contract){host.append(rhDashboardCard(contract,today));});
 else host.append('Aucun contrat actif confirmé.');
 var past=document.createElement('details');
 var summary=document.createElement('summary');
 summary.textContent='Historique ('+history.length+')';
 past.append(summary);
 history.forEach(function(contract){past.append(rhDashboardCard(contract,today));});
 host.append(past);
 var payments=document.createElement('details');
 rhText(payments,'summary','Historique des heures payées');
 if(!MOIS_PAYES.length)rhText(payments,'p','Aucune saisie historique.');
 MOIS_PAYES.slice().sort(function(a,b){return b.annee-a.annee||b.mois-a.mois;}).forEach(function(payment){
  var person=EMP[payment.emp_id];
  rhText(payments,'p',(person?person.name:payment.emp_id)+' · '+payment.annee+'-'+
    String(payment.mois).padStart(2,'0')+' · '+rhHours(payment.h_payees*60)+' payées');
 });
 host.append(payments);
}

function rhContractMonthTarget(contract, month, period){
 var year=month.slice(0,4),monthNumber=Number(month.slice(5,7));
 if(contract.mode!=='cdi'){
  var value=contract.monthly_targets?.[year]?.[monthNumber];
  return value==null?null:Number(value)*60;
 }
 if(contract.yearly_hours==null)return null;
 var full=rhAnnualisationPeriod(month);
 if(!full)return null;
 var next=new Date(Date.UTC(Number(year),monthNumber,1)).toISOString().slice(0,10);
 var start=period.start>month?period.start:month;
 var end=period.end<next?rhDayAdd(period.end,1):next;
 return Number(contract.yearly_hours)*60*Math.max(0,Date.parse(end)-Date.parse(start))/
   (Date.parse(rhDayAdd(full.end,1))-Date.parse(full.start));
}

async function rhRenderContractLedger(host,contract,period,today){
 if(!period||!period.start||!period.end||period.start>period.end)return;
 try {
  var bounds={emp_id:contract.emp_id,contract_id:contract.id,from:period.start,to:period.end};
  var results=await Promise.all([
   rhMonthApi('contract_months',bounds),
   supaGet('planning','emp_id=eq.'+encodeURIComponent(contract.emp_id)+'&date=gte.'+
     period.start+'&date=lte.'+period.end+'&order=date.asc,id.asc&limit=5000')
  ]);
  if(!host.isConnected)return;
  var closed=new Map(results[0].map(function(m){return [m.month,m.shifts];}));
  if(!Array.isArray(results[1]))throw new Error('Planning indisponible');
  var open=results[1].filter(function(row){return !row.contract_id||row.contract_id===contract.id;});
  var confirmed=0,provisional=0,forecast=0,targetToDate=0,knownTarget=true;
  var table=document.createElement('table');
  table.className='rh-contract-ledger';
  var heading=table.insertRow();
  ['Mois','Repère','Travaillées','Créditées','Statut'].forEach(function(label){rhText(heading,'th',label);});
  var sickDays=new Set(),sickEntries=[],leaveEntries=new Map();
  var cpRequests=(typeof CGL==='undefined'?[]:CGL).filter(function(request){
   return request.empId===contract.emp_id&&request.type==='CP'&&request.status==='accepted'&&
     request.from<=period.end&&request.to>=period.start;
  });
  for(var month=period.start.slice(0,7)+'-01';month<=period.end;){
   var next=rhDayAdd(month.slice(0,8)+'28',4).slice(0,7)+'-01';
   var snapshot=closed.get(month);
   var target=rhContractMonthTarget(contract,month,period);
   var works=0,credits=0;
   var shifts=snapshot||open.filter(function(row){return row.date>=month&&row.date<next;});
   for(var row of shifts){
    var planned=rhMinutes(row.heure_debut,row.heure_fin);
    var post=(row.poste||'').trim().toLowerCase();
    var absence=post==='vacances / cp'||/absent|maladie/.test(post);
    var work=snapshot?row.work_minutes:absence?0:planned;
    var credit=snapshot?row.credit_minutes:post==='vacances / cp'?planned:post==='absent - maladie hors carence'?Number(row.rh_scheduled_absence_minutes)||0:0;
    if(snapshot||row.date<=today){works+=work;credits+=credit;}
    if(!snapshot&&row.date>today)forecast+=work+credit;
    if(post==='vacances / cp')leaveEntries.set(row.date,(leaveEntries.get(row.date)||0)+credit);
    if(row.date<=today&&/maladie/.test(post)){
     sickDays.add(row.date);
     sickEntries.push(jjmmaaaa(row.date)+' · '+row.poste+' · '+rhHours(credit)+' créditées');
    }
   }
   if(snapshot)confirmed+=works+credits;
   else provisional+=works+credits;
   if(month<=today){
    if(target==null)knownTarget=false;
    else {
     var start=period.start>month?period.start:month;
     var end=period.end<next?rhDayAdd(period.end,1):next;
     var cut=rhDayAdd(today,1)<end?rhDayAdd(today,1):end;
     targetToDate+=target*(Date.parse(cut)-Date.parse(start))/(Date.parse(end)-Date.parse(start));
    }
   }
   var tr=table.insertRow();
   var difference=month>today||target==null?null:works+credits-target;
   [month.slice(0,7),target==null?'—':rhHours(Math.round(target)),rhHours(works),rhHours(credits),
    snapshot?'Clôturé':month>today?'À venir':'Provisoire',
    difference==null?'—':rhHours(Math.round(difference))].forEach(function(value){rhText(tr,'td',value);});
   month=next;
  }
  rhText(heading,'th','Écart');
  var quota=contract.mode==='cdi'?contract.yearly_hours:contract.base_hours;
  host.replaceChildren();
  var metrics=document.createElement('div');
  metrics.className='rh-contract-metrics';
  host.append(metrics);
  rhContractMetric(metrics,'Validées au compteur',rhHours(confirmed));
  rhContractMetric(metrics,'Planifiées à venir',rhHours(forecast));
  var delta=Math.round(confirmed+provisional-targetToDate);
  rhContractMetric(metrics,provisional?'Écart à date · provisoire':'Écart à date',
    knownTarget?(delta===0?'À l’objectif':rhHours(Math.abs(delta))+(delta>0?' d’avance':' de retard')):'Repère à renseigner');
  if(quota!=null)rhContractMetric(metrics,'Restant après validation',rhHours(Math.max(0,Number(quota)*60-confirmed)));
  var sickLabel=sickDays.size?sickDays.size+' j avec arrêt enregistré':'Aucun arrêt enregistré';
  rhContractRecords(host,'Maladie · '+sickLabel,sickEntries);
  var leaveLabel=[];
  if(leaveEntries.size)leaveLabel.push(leaveEntries.size+' j au planning');
  if(cpRequests.length)leaveLabel.push(cpRequests.length+' période'+(cpRequests.length>1?'s':'')+' validée'+(cpRequests.length>1?'s':''));
  var leaveLines=cpRequests.map(function(request){return jjmmaaaa(request.from)+' au '+jjmmaaaa(request.to);});
  leaveEntries.forEach(function(minutes,date){
   if(!cpRequests.some(function(request){return request.from<=date&&request.to>=date;}))
    leaveLines.push(jjmmaaaa(date)+' · '+rhHours(minutes)+' créditées');
  });
  rhContractRecords(host,'Congés payés · '+(leaveLabel.join(' · ')||'Aucun congé enregistré'),leaveLines);
  var ledger=document.createElement('details');
  ledger.className='rh-contract-records';
  rhText(ledger,'summary','Heures par mois');
  var scroll=document.createElement('div');
  scroll.style.overflowX='auto';
  scroll.append(table);
  ledger.append(scroll);
  host.append(ledger);
 }catch(error){
  if(host.isConnected)host.textContent='Compteurs indisponibles : '+error.message;
 }
}

function rhContractMetric(container,label,value){
 var tile=document.createElement('div');
 tile.className='rh-contract-metric';
 rhText(tile,'strong',value);
 rhText(tile,'span',label);
 container.append(tile);
}

function rhContractRecords(container,label,entries){
 var block=document.createElement(entries.length?'details':'div');
 block.className='rh-contract-records';
 rhText(block,entries.length?'summary':'p',label);
 if(entries.length){
  var list=document.createElement('ul');
  entries.forEach(function(entry){rhText(list,'li',entry);});
  block.append(list);
 }
 container.append(block);
}
