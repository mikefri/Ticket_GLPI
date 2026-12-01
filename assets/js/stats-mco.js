// assets/js/stats-mco.js
// Tableau de bord MCO – volumes de tickets, répartition par statut, courbes d'évolution (admin only)

import './app.js';
import { db } from './firebase-init.js';
import { requireAuth, toast } from './app.js';

import {
  collection, getDocs
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";

// ─── Constantes ─────────────────────────────────────────────────────────────
const STATUSES = ['Ouvert', 'En cours', 'En attente', 'Résolu', 'Fermé'];
const STATUS_COLORS = {
  'Ouvert':     '#ef5350',
  'En cours':   '#ff8c42',
  'En attente': '#ffc107',
  'Résolu':     '#4caf50',
  'Fermé':      '#9e9e9e'
};
const MONTHS = ['Janv', 'Févr', 'Mars', 'Avr', 'Mai', 'Juin', 'Juil', 'Août', 'Sept', 'Oct', 'Nov', 'Déc'];
const PALETTE = ['#0ea5a5', '#1d4ed8', '#eab308', '#ef4444', '#22c55e', '#a855f7', '#f97316', '#14b8a6'];

// ─── State ──────────────────────────────────────────────────────────────────
let allTickets = [];
let selectedYear = new Date().getFullYear();
let selectedScope = 'all'; // 'all' | 'national' | 'local'
const charts = {};

// ─── Helpers ────────────────────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);

function toDate(ts) {
  if (!ts) return null;
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  return isNaN(d.getTime()) ? null : d;
}

// Date de clôture/résolution (même logique de repli que stats-v2)
function endDate(t) {
  if (t.status !== 'Fermé' && t.status !== 'Résolu') return null;
  return toDate(t.closedAt) || toDate(t.resolvedAt) || toDate(t.updatedAt) || toDate(t.createdAt);
}

// Date de clôture "définitive" uniquement (statut Fermé) pour le courbe clôturés
function closedDate(t) {
  if (t.status !== 'Fermé') return null;
  return toDate(t.closedAt) || toDate(t.updatedAt) || toDate(t.createdAt);
}

const isNational = (t) => t.isNational === true;
const inScope = (t) =>
  selectedScope === 'all' ? true :
  selectedScope === 'national' ? isNational(t) : !isNational(t);

function pct(n, total) {
  return total ? `${Math.round((n / total) * 1000) / 10} %` : '–';
}

// Numéro de semaine ISO + année ISO
function isoWeek(date) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  return { year: d.getUTCFullYear(), week };
}

function mkChart(id, cfg) {
  if (charts[id]) charts[id].destroy();
  const ctx = $(id);
  if (!ctx) return;
  charts[id] = new Chart(ctx, cfg);
}

const intAxis = { beginAtZero: true, ticks: { precision: 0 } };

// ─── Calculs ────────────────────────────────────────────────────────────────
function compute(year) {
  const now = new Date();
  const lastMonth = (year === now.getFullYear()) ? now.getMonth() : 11;

  // Tickets créés dans l'année (tous périmètres) puis filtrés selon le périmètre choisi
  const createdAll = allTickets.filter(t => {
    const d = toDate(t.createdAt);
    return d && d.getFullYear() === year;
  });
  const created = createdAll.filter(inScope);
  const pool = allTickets.filter(inScope);

  // Statuts (tickets créés dans l'année)
  const byStatus = Object.fromEntries(STATUSES.map(s => [s, 0]));
  created.forEach(t => { if (byStatus[t.status] !== undefined) byStatus[t.status]++; });

  // Mensuel
  const monthly = MONTHS.map((_, i) => ({
    created: 0, closed: 0,
    status: Object.fromEntries(STATUSES.map(s => [s, 0]))
  }));
  created.forEach(t => {
    const m = toDate(t.createdAt).getMonth();
    monthly[m].created++;
    if (monthly[m].status[t.status] !== undefined) monthly[m].status[t.status]++;
  });
  // Clôturés dans l'année (quelle que soit la date de création)
  pool.forEach(t => {
    const d = closedDate(t);
    if (d && d.getFullYear() === year) monthly[d.getMonth()].closed++;
  });

  // Hebdomadaire (créations)
  const weekMap = new Map();
  created.forEach(t => {
    const { year: wy, week } = isoWeek(toDate(t.createdAt));
    if (wy !== year) return;
    weekMap.set(week, (weekMap.get(week) || 0) + 1);
  });
  const nowWeek = isoWeek(now);
  const maxWeek = (year === nowWeek.year) ? nowWeek.week : 52;
  const weekLabels = [], weekValues = [];
  for (let w = 1; w <= maxWeek; w++) {
    weekLabels.push('S' + w);
    weekValues.push(weekMap.get(w) || 0);
  }

  // Catégories
  const byCat = {};
  created.forEach(t => {
    const c = t.category || 'Non renseignée';
    byCat[c] = (byCat[c] || 0) + 1;
  });

  // Délai moyen de résolution (jours) sur tickets résolus/fermés créés dans l'année
  const delays = [];
  created.forEach(t => {
    const e = endDate(t), c = toDate(t.createdAt);
    if (e && c) delays.push(Math.max(0, (e - c) / 86400000));
  });
  const avgDelay = delays.length ? delays.reduce((a, b) => a + b, 0) / delays.length : null;

  // Stock en cours, toutes années confondues
  const stock = pool.filter(t => t.status === 'Ouvert' || t.status === 'En cours' || t.status === 'En attente').length;

  // Nationaux vs locaux (indépendant du filtre de périmètre)
  const scopeMonthly = MONTHS.map(() => ({ national: 0, local: 0 }));
  const nationalTickets = createdAll.filter(isNational);
  createdAll.forEach(t => {
    const m = toDate(t.createdAt).getMonth();
    scopeMonthly[m][isNational(t) ? 'national' : 'local']++;
  });
  const nationalByStatus = Object.fromEntries(STATUSES.map(s => [s, 0]));
  nationalTickets.forEach(t => { if (nationalByStatus[t.status] !== undefined) nationalByStatus[t.status]++; });

  return { year, lastMonth, created, createdAll, nationalTickets, nationalByStatus, scopeMonthly, byStatus, monthly, weekLabels, weekValues, byCat, avgDelay, stock };
}

// ─── Rendu ──────────────────────────────────────────────────────────────────
function render() {
  const r = compute(selectedYear);
  const total = r.created.length;
  const months = r.lastMonth + 1;
  const labels = MONTHS.slice(0, months);
  const monthly = r.monthly.slice(0, months);

  // Sous-titre
  const today = new Date();
  $('mco-subtitle').textContent =
    `Du 1er janvier ${selectedYear} ` +
    (selectedYear === today.getFullYear() ? `au ${today.toLocaleDateString('fr-FR')}` : 'au 31 décembre') +
    ` · données Firestore · édité le ${today.toLocaleDateString('fr-FR')}`;

  // KPIs statut
  $('kpi-created').textContent = total;
  $('kpi-created-sub').textContent = `en ${selectedYear}`;
  const map = { open: 'Ouvert', progress: 'En cours', wait: 'En attente', solved: 'Résolu', closed: 'Fermé' };
  Object.entries(map).forEach(([k, s]) => {
    $(`kpi-${k}`).textContent = r.byStatus[s];
    $(`kpi-${k}-pct`).textContent = pct(r.byStatus[s], total);
  });

  // KPIs secondaires
  $('kpi-rate').textContent = pct(r.byStatus['Résolu'] + r.byStatus['Fermé'], total);
  $('kpi-delay').textContent = r.avgDelay === null ? '–' : `${r.avgDelay.toFixed(1).replace('.', ',')} j`;
  $('kpi-avg-month').textContent = (total / months).toFixed(1).replace('.', ',') + ' / mois';
  $('kpi-stock').textContent = r.stock;

  // KPI nationaux (sur l'ensemble des tickets de l'année)
  $('kpi-national').textContent = r.nationalTickets.length;
  $('kpi-national-sub').textContent = `${pct(r.nationalTickets.length, r.createdAll.length)} des tickets ${selectedYear}`;

  // Graphique mensuel : créés vs clôturés
  mkChart('chartMonthly', {
    type: 'bar',
    data: {
      labels,
      datasets: [
        { label: 'Créés', data: monthly.map(m => m.created), backgroundColor: '#4a9eff' },
        { label: 'Clôturés', data: monthly.map(m => m.closed), backgroundColor: '#4caf50' }
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      scales: { y: intAxis },
      plugins: { legend: { position: 'bottom' } }
    }
  });

  // Doughnut statuts
  mkChart('chartStatus', {
    type: 'doughnut',
    data: {
      labels: STATUSES,
      datasets: [{ data: STATUSES.map(s => r.byStatus[s]), backgroundColor: STATUSES.map(s => STATUS_COLORS[s]) }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { position: 'bottom' },
        tooltip: {
          callbacks: {
            label: (c) => `${c.label} : ${c.parsed} (${pct(c.parsed, total)})`
          }
        }
      }
    }
  });

  // Cumul
  let cc = 0, cl = 0;
  const cumCreated = monthly.map(m => (cc += m.created));
  const cumClosed = monthly.map(m => (cl += m.closed));
  mkChart('chartCumul', {
    type: 'line',
    data: {
      labels,
      datasets: [
        { label: 'Cumul créés', data: cumCreated, borderColor: '#4a9eff', backgroundColor: 'rgba(74,158,255,.15)', fill: true, tension: .25 },
        { label: 'Cumul clôturés', data: cumClosed, borderColor: '#4caf50', backgroundColor: 'rgba(76,175,80,.15)', fill: true, tension: .25 }
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      scales: { y: intAxis },
      plugins: { legend: { position: 'bottom' } }
    }
  });

  // Hebdo
  mkChart('chartWeekly', {
    type: 'line',
    data: {
      labels: r.weekLabels,
      datasets: [{ label: 'Tickets créés / semaine', data: r.weekValues, borderColor: '#0ea5a5', backgroundColor: 'rgba(14,165,165,.15)', fill: true, tension: .25, pointRadius: 2 }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      scales: { y: intAxis },
      plugins: { legend: { display: false } }
    }
  });

  // Catégories
  const catLabels = Object.keys(r.byCat).sort((a, b) => r.byCat[b] - r.byCat[a]);
  mkChart('chartCategory', {
    type: 'bar',
    data: {
      labels: catLabels,
      datasets: [{ label: 'Tickets', data: catLabels.map(c => r.byCat[c]), backgroundColor: catLabels.map((_, i) => PALETTE[i % PALETTE.length]) }]
    },
    options: {
      indexAxis: 'y', responsive: true, maintainAspectRatio: false,
      scales: { x: intAxis },
      plugins: { legend: { display: false } }
    }
  });

  // Barres empilées par statut actuel
  mkChart('chartStacked', {
    type: 'bar',
    data: {
      labels,
      datasets: STATUSES.map(s => ({
        label: s, data: monthly.map(m => m.status[s]), backgroundColor: STATUS_COLORS[s]
      }))
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      scales: { x: { stacked: true }, y: { stacked: true, ...intAxis } },
      plugins: { legend: { position: 'bottom' } }
    }
  });

  // Nationaux vs locaux par mois
  mkChart('chartScope', {
    type: 'bar',
    data: {
      labels,
      datasets: [
        { label: 'Nationaux', data: r.scopeMonthly.slice(0, months).map(m => m.national), backgroundColor: '#1d4ed8' },
        { label: 'Locaux', data: r.scopeMonthly.slice(0, months).map(m => m.local), backgroundColor: '#90caf9' }
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      scales: { x: { stacked: true }, y: { stacked: true, ...intAxis } },
      plugins: { legend: { position: 'bottom' } }
    }
  });

  // Statuts des tickets nationaux
  const nTotal = r.nationalTickets.length;
  mkChart('chartNationalStatus', {
    type: 'doughnut',
    data: {
      labels: STATUSES,
      datasets: [{ data: STATUSES.map(s => r.nationalByStatus[s]), backgroundColor: STATUSES.map(s => STATUS_COLORS[s]) }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { position: 'bottom' },
        tooltip: { callbacks: { label: (c) => `${c.label} : ${c.parsed} (${pct(c.parsed, nTotal)})` } }
      }
    }
  });

  renderNationalList(r);
  renderTable(r, months);
}

function renderNationalList(r) {
  const tbody = document.querySelector('#table-national tbody');
  tbody.innerHTML = '';
  $('national-count').textContent = r.nationalTickets.length;

  if (!r.nationalTickets.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="text-center text-muted py-3">Aucun ticket national sur cette période</td></tr>';
    return;
  }

  const now = Date.now();
  const rows = [...r.nationalTickets].sort((a, b) => toDate(b.createdAt) - toDate(a.createdAt));
  rows.forEach(t => {
    const c = toDate(t.createdAt);
    const done = t.status === 'Résolu' || t.status === 'Fermé';
    const e = endDate(t);
    const age = Math.max(0, Math.floor(((done && e ? e.getTime() : now) - c.getTime()) / 86400000));

    const tr = document.createElement('tr');
    const tdId = document.createElement('td');
    const a = document.createElement('a');
    a.href = `ticket-detail.html?id=${t.id}`;
    a.textContent = t.id.substring(0, 5);
    a.title = t.id;
    tdId.appendChild(a);

    const tdTitle = document.createElement('td');
    tdTitle.textContent = t.title || 'Sans titre';
    const tdCat = document.createElement('td');
    tdCat.textContent = t.category || '–';
    const tdDate = document.createElement('td');
    tdDate.textContent = c.toLocaleDateString('fr-FR');
    const tdStatus = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.style.background = STATUS_COLORS[t.status] || '#888';
    badge.style.color = t.status === 'En attente' ? '#000' : '#fff';
    badge.textContent = t.status || '–';
    tdStatus.appendChild(badge);
    const tdAge = document.createElement('td');
    tdAge.className = 'text-end';
    tdAge.textContent = age;

    tr.append(tdId, tdTitle, tdCat, tdDate, tdStatus, tdAge);
    tbody.appendChild(tr);
  });
}

function renderTable(r, months) {
  const tbody = document.querySelector('#table-monthly tbody');
  const tfoot = document.querySelector('#table-monthly tfoot');
  tbody.innerHTML = '';
  tfoot.innerHTML = '';

  const tot = { created: 0, closed: 0, status: Object.fromEntries(STATUSES.map(s => [s, 0])) };

  for (let i = 0; i < months; i++) {
    const m = r.monthly[i];
    const solde = m.created - m.closed;
    tot.created += m.created;
    tot.closed += m.closed;
    STATUSES.forEach(s => tot.status[s] += m.status[s]);

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="text-start">${MONTHS[i]} ${r.year}</td>
      <td>${m.created}</td>
      <td>${m.closed}</td>
      <td class="${solde > 0 ? 'neg' : solde < 0 ? 'pos' : ''}">${solde > 0 ? '+' : ''}${solde}</td>
      ${STATUSES.map(s => `<td>${m.status[s]}</td>`).join('')}`;
    tbody.appendChild(tr);
  }

  const soldeTot = tot.created - tot.closed;
  const trf = document.createElement('tr');
  trf.innerHTML = `
    <td class="text-start">Total ${r.year}</td>
    <td>${tot.created}</td>
    <td>${tot.closed}</td>
    <td>${soldeTot > 0 ? '+' : ''}${soldeTot}</td>
    ${STATUSES.map(s => `<td>${tot.status[s]}</td>`).join('')}`;
  tfoot.appendChild(trf);
}

// ─── Chargement ─────────────────────────────────────────────────────────────
async function loadData() {
  try {
    const snap = await getDocs(collection(db, 'tickets'));
    allTickets = [];
    snap.forEach(d => allTickets.push({ id: d.id, ...d.data() }));

    // Années disponibles
    const years = new Set([new Date().getFullYear()]);
    allTickets.forEach(t => {
      const d = toDate(t.createdAt);
      if (d) years.add(d.getFullYear());
    });
    const sorted = [...years].sort((a, b) => b - a);
    if (!sorted.includes(selectedYear)) selectedYear = sorted[0];

    const sel = $('year-select');
    sel.innerHTML = sorted.map(y => `<option value="${y}" ${y === selectedYear ? 'selected' : ''}>${y}</option>`).join('');

    render();
  } catch (e) {
    console.error('[stats-mco] Erreur de chargement:', e);
    toast('Erreur lors du chargement : ' + e.message);
  }
}

// ─── Événements ─────────────────────────────────────────────────────────────
$('year-select')?.addEventListener('change', (e) => {
  selectedYear = parseInt(e.target.value, 10);
  render();
});
$('scope-select')?.addEventListener('change', (e) => {
  selectedScope = e.target.value;
  render();
});
$('btn-refresh')?.addEventListener('click', async () => {
  await loadData();
  toast('Données actualisées');
});
$('btn-print')?.addEventListener('click', () => window.print());

// ─── Bootstrap ──────────────────────────────────────────────────────────────
(async () => {
  const user = await requireAuth(true);
  if (!user) return;

  // Le flag admin est posé de façon asynchrone par app.js : on attend un court instant
  for (let i = 0; i < 25 && window.__isAdmin !== true; i++) {
    await new Promise(r => setTimeout(r, 200));
  }
  if (window.__isAdmin !== true) {
    toast('Accès admin requis');
    setTimeout(() => window.location.href = 'tickets.html', 800);
    return;
  }

  $('nav-stats-mco')?.classList.remove('d-none');
  await loadData();
})();
