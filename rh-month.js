/* RH monthly workflow. All writes go through the attendance/month API. */
async function rhMonthApi(action, payload = {}) {
  const response = await fetch(SUPA_URL + '/rest/v1/rpc/rh_month_api', {
    method: 'POST',
    headers: {apikey: SUPA_KEY, 'Content-Type': 'application/json'},
    body: JSON.stringify({action, payload, session_token: RH.token})
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message || 'Service RH indisponible');
  return result;
}

function rhDialog(id, title) {
  let dialog = document.getElementById(id);
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = id;
    dialog.className = 'rh-dialog';
    const heading = document.createElement('h2');
    heading.id = id + '-title';
    dialog.setAttribute('aria-labelledby', heading.id);
    const body = document.createElement('div');
    body.className = 'rh-dialog-body';
    const close = document.createElement('button');
    close.className = 'cnclbtn';
    close.textContent = 'Fermer';
    close.onclick = () => dialog.close();
    dialog.append(heading, body, close);
    document.body.append(dialog);
  }
  dialog.querySelector('h2').textContent = title;
  const body = dialog.querySelector('.rh-dialog-body');
  body.replaceChildren();
  if (!dialog.open) dialog.showModal();
  return body;
}

function rhAction(text, action) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'vbtn';
  button.textContent = text;
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      await action();
    } catch (error) {
      showToast(error.message);
    } finally {
      button.disabled = false;
    }
  });
  return button;
}

function rhText(parent, tag, content) {
  const element = document.createElement(tag);
  element.textContent = content;
  parent.append(element);
  return element;
}

function rhLocalTime(value) {
  return new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short'
  }).format(new Date(value));
}

async function rhOpenAttendance() {
  const body = rhDialog('rh-attendance-dialog', 'Pointage');
  body.textContent = 'Chargement du pointage…';
  let entries;
  try {
    entries = await rhMonthApi('my_attendance');
  } catch (error) {
    body.textContent = error.message;
    return;
  }
  body.replaceChildren();
  const open = entries.find(entry => !entry.departure);
  if (open) rhText(body, 'p', 'Arrivée enregistrée le ' + rhLocalTime(open.arrival));
  const pendingAction = open ? 'departure' : 'arrival';
  const request = crypto.randomUUID();
  body.append(rhAction(open ? 'Je pars' : 'Je suis arrivé', async () => {
    await rhMonthApi(pendingAction, {request_id: request});
    await rhOpenAttendance();
  }));
  rhText(body, 'h3', 'Mon historique');
  if (!entries.length) rhText(body, 'p', 'Aucun pointage enregistré.');
  for (const entry of entries) {
    rhText(body, 'p', rhLocalTime(entry.arrival) + ' — ' +
      (entry.departure ? rhLocalTime(entry.departure) : 'Départ non pointé'));
  }
}

function rhMountMonthReview(month, host) {
  if (!CU || CU.role !== 'gerant') return;
  const block = document.createElement('div');
  block.className = 'card';
  const status = rhText(block, 'p', 'Vérification du statut…');
  const button = rhAction('Valider le mois', () => rhOpenMonthReview(month, host));
  button.hidden = true;
  block.append(button);
  host.append(block);
  rhMonthApi('month_status', {month}).then(result => {
    status.textContent = result.closed ? 'Clôturé' : 'À valider';
    button.textContent = result.closed ? 'Voir le mois clôturé' : 'Valider le mois';
    button.hidden = false;
  }).catch(() => {
    status.textContent = 'Clôture mensuelle indisponible';
  });
}

function rhReviewLine(parent, row, closed, inputs) {
  const box = document.createElement('div');
  box.className = 'rh-review-line';
  parent.append(box);
  rhText(box, 'strong', jjmmaaaa(row.date) + ' · ' + (row.poste || 'Créneau'));
  rhText(box, 'p', 'Prévu : ' + (row.heure_debut || '—') + ' à ' + (row.heure_fin || '—'));
  if (row.credit_minutes || row.category === 'credited_absence')
    rhText(box, 'p', 'Crédit : ' + rhHours(row.credit_minutes));
  if (row.category !== 'work') return;
  if (closed) {
    rhText(box, 'p', 'Retenu : ' + rhHours(row.work_minutes));
    return;
  }
  const label = rhText(box, 'label', 'Minutes travaillées retenues ');
  const input = document.createElement('input');
  input.type = 'number';
  input.min = '0';
  input.max = '1440';
  input.step = '1';
  input.required = true;
  input.value = String(row.work_minutes);
  label.append(input);
  inputs.set(row.id, input);
}

async function rhOpenMonthReview(month) {
  const body = rhDialog('rh-month-dialog', 'Validation du mois · ' + month.slice(0, 7));
  body.textContent = 'Chargement de l’équipe…';
  const review = await rhMonthApi('month_review', {month});
  body.replaceChildren();
  rhText(body, 'p', review.closed ? 'Mois clôturé' : 'Vérifiez les heures retenues avant de clôturer.');
  const inputs = new Map();
  for (const person of review.people) {
    const group = document.createElement('details');
    body.append(group);
    rhText(group, 'summary', person.name + ' · ' + rhHours(person.work_minutes) + ' travaillées');
    if (!person.attendance.length) rhText(group, 'p', 'Aucun pointage enregistré.');
    for (const entry of person.attendance) {
      rhText(group, 'p', 'Pointé : ' + rhLocalTime(entry.arrival) + ' — ' +
        (entry.departure ? rhLocalTime(entry.departure) : 'départ manquant'));
      if (!review.closed) {
        const editor = document.createElement('div');
        group.append(editor);
        group.append(rhAction('Corriger ce pointage', () => {
          editor.replaceChildren();
          rhCorrectPointage(entry, month, editor);
        }));
      }
    }
    for (const row of person.shifts) rhReviewLine(group, row, review.closed, inputs);
  }
  if (review.closed) {
    body.append(rhAction('Rouvrir le mois', async () => {
      const reason = prompt('Motif de réouverture');
      if (!reason || !reason.trim()) return;
      await rhMonthApi('reopen_month', {month, reason: reason.trim()});
      document.getElementById('rh-month-dialog').close();
      await renderPlanningMonth();
    }));
    return;
  }
  const request = crypto.randomUUID();
  body.append(rhAction('Confirmer la clôture de toute l’équipe', async () => {
    const retained = [];
    for (const [shift_id, input] of inputs) {
      if (!input.reportValidity()) return;
      retained.push({shift_id, minutes: input.valueAsNumber});
    }
    await rhMonthApi('close_month', {month, request_id: request, revision: review.revision, retained});
    document.getElementById('rh-month-dialog').close();
    await renderPlanningMonth();
  }));
}

async function rhExportReviewedMonth(type, month) {
  const printWindow = type === 'pdf' ? window.open('', '_blank') : null;
  try {
    if (type === 'pdf' && !printWindow) throw new Error('Autorisez l’ouverture de la fenêtre PDF.');
    const review = await rhMonthApi('month_review', {month});
    const state = review.closed ? 'Clôturé' : 'Provisoire';
    const rows = [['Salarié', 'Date', 'Poste', 'Début prévu', 'Fin prévue',
      'Minutes travaillées retenues', 'Minutes créditées', 'Statut']];
    for (const person of review.people) {
      for (const shift of person.shifts) {
        rows.push([person.name, shift.date, shift.poste || '', shift.heure_debut || '',
          shift.heure_fin || '', shift.work_minutes, shift.credit_minutes, state]);
      }
    }
    const title = 'Jungle Park · Heures du mois ' + month.slice(0, 7) + ' · ' + state;
    if (!printWindow) {
      downloadCSV('RH-' + month.slice(0, 7) + '.csv', [[title], ...rows].map(row =>
        row.map(value => typeof value === 'string' && /^[\s]*[=+@-]/.test(value)
          ? "'" + value : value)
      ));
      return;
    }
    const doc = printWindow.document;
    doc.title = title;
    rhText(doc.body, 'h1', title);
    const table = doc.createElement('table');
    table.setAttribute('border', '1');
    table.setAttribute('cellpadding', '6');
    for (const [index, row] of rows.entries()) {
      const tr = table.insertRow();
      for (const value of row) {
        const cell = doc.createElement(index ? 'td' : 'th');
        cell.textContent = value;
        tr.append(cell);
      }
    }
    doc.body.append(table);
    printWindow.focus();
    printWindow.print();
  } catch (error) {
    if (printWindow) printWindow.close();
    showToast(error.message);
  }
}

function rhTimeInput(parent, title, timestamp, required) {
  const label = rhText(parent, 'label', title);
  const input = document.createElement('input');
  input.type = 'datetime-local';
  input.required = required;
  if (timestamp) {
    const parts = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit',
      day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    });
    input.value = parts.format(new Date(timestamp)).replace(' ', 'T');
  }
  label.append(input);
  return input;
}

function rhCorrectPointage(entry, month, parent) {
  const form = document.createElement('div');
  parent.append(form);
  const arrival = rhTimeInput(form, 'Arrivée (heure de Paris) ', entry.arrival, true);
  const departure = rhTimeInput(form, 'Départ (heure de Paris) ', entry.departure, false);
  const label = rhText(form, 'label', 'Motif de correction ');
  const reason = document.createElement('textarea');
  reason.required = true;
  label.append(reason);
  form.append(rhAction('Enregistrer la correction', async () => {
    if (!arrival.reportValidity() || !departure.reportValidity() || !reason.reportValidity()) return;
    if (!reason.value.trim()) throw new Error('Motif de correction requis');
    await rhMonthApi('correct_attendance', {
      id: entry.id, arrival: arrival.value, departure: departure.value || null, reason: reason.value.trim()
    });
    await rhOpenMonthReview(month);
  }));
  form.append(rhAction('Annuler la correction', () => form.remove()));
}
