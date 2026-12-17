/* Calculation engine. All money is integer centavos. Balances are never stored: they are
   replayed from the ledger, so editing or deleting a record reverses its effect exactly. */
const E = (() => {
const pad = n => String(n).padStart(2, '0');
const iso = d => `${d.getUTCFullYear()}-${pad(d.getUTCMonth()+1)}-${pad(d.getUTCDate())}`;
const D = s => new Date(s + 'T00:00:00Z');
const addDays = (s, n) => { const d = D(s); d.setUTCDate(d.getUTCDate()+n); return iso(d); };
const diffDays = (a, b) => Math.round((D(b)-D(a))/864e5);
const addMonths = (s, n, day) => { const d = D(s); const y = d.getUTCFullYear(), m = d.getUTCMonth()+n;
  const last = new Date(Date.UTC(y, m+1, 0)).getUTCDate();
  return iso(new Date(Date.UTC(y, m, Math.min(day || d.getUTCDate(), last)))); };
const monthEnd = ym => addDays(addMonths(ym+'-01', 1), -1);

/* k-th occurrence of a schedule (k = 0 is `first`) */
function occ(first, freq, k, anchor) {
  const day = anchor || D(first).getUTCDate();
  if (freq === 'once') return k === 0 ? first : null;
  if (freq === 'weekly') return addDays(first, 7*k);
  if (freq === 'biweekly') return addDays(first, 14*k);
  if (freq === 'quarterly') return addMonths(first, 3*k, day);
  if (freq === 'annual') return addMonths(first, 12*k, day);
  if (freq === 'semimonthly') {
    const low = day > 15 ? day-15 : day, startsHigh = D(first).getUTCDate() > 15 ? 1 : 0, i = k + startsHigh;
    return addMonths(first.slice(0,7)+'-01', Math.floor(i/2), (i%2+2)%2 ? low+15 : low);
  }
  return addMonths(first, k, day);
}
const PPY = {weekly:52, biweekly:26, semimonthly:24, monthly:12, quarterly:4, annual:1, once:12};
const perMonth = (c, freq) => freq === 'once' ? 0 : Math.round(c * PPY[freq] / 12);

/* Effect of one transaction on accounts, reservations and debts */
function apply(s, t) {
  const bal = (a, v) => { if (a) s.bal[a] = (s.bal[a]||0) + v; };
  const res = (a, g, v) => { s.res[a] = s.res[a] || {}; s.res[a][g] = (s.res[a][g]||0) + v; };
  const debt = id => s.debt[id] || (s.debt[id] = blankDebt(0));
  const goal = id => s.goal[id] || (s.goal[id] = {in:0, out:0, spent:0});
  const c = t.cents;
  switch (t.type) {
    case 'income': case 'deposit': bal(t.to, c); break;
    case 'withdrawal': bal(t.from, -c); break;
    case 'adjust': bal(t.to, t.delta); break;
    case 'transfer': bal(t.from, -c); bal(t.to, c); break;
    case 'expense': bal(t.from, -c);
      if (t.goalId && t.useFund) { res(t.from, t.goalId, -c); goal(t.goalId).spent += c; } break;
    case 'save':
      if (t.to && t.to !== t.from) { bal(t.from, -c); bal(t.to, c); res(t.to, t.goalId, c); }
      else res(t.from, t.goalId, c);
      goal(t.goalId).in += c; break;
    case 'unsave': res(t.from, t.goalId, -c);
      if (t.to && t.to !== t.from) { bal(t.from, -c); bal(t.to, c); }
      goal(t.goalId).out += c; break;
    case 'borrow': bal(t.to, c); debt(t.debtId).out += c; debt(t.debtId).charged += c; break;
    case 'charge': debt(t.debtId).out += c; debt(t.debtId).charged += c; break;
    case 'interest': debt(t.debtId).accrued += c; break;
    case 'debtpay': { bal(t.from, -c); const d = debt(t.debtId);
      d.out -= t.principal; d.paidP += t.principal; d.paidI += t.interest; d.paidF += t.fees;
      if (d.manual) d.accrued -= t.interest;
      if (t.completes) { d.done++; d.partial = 0; } else d.partial += t.principal + t.interest;
      break; }
  }
}
const blankDebt = out => ({out, accrued:0, paidP:0, paidI:0, paidF:0, charged:0, done:0, partial:0});
const byDate = (a, b) => a.date.localeCompare(b.date) || (a.ts||0)-(b.ts||0);

/* db = {accounts, debts, tx} maps; asOf optional (inclusive) */
function replay(db, asOf) {
  const s = {bal:{}, res:{}, debt:{}, goal:{}};
  const list = Object.values(db.tx).filter(Boolean).sort(byDate);
  const firstUse = {};
  for (const t of list) for (const k of [t.from, t.to, t.debtId]) if (k && !firstUse[k]) firstUse[k] = t.date;
  const live = x => { if (!asOf) return true; const f = firstUse[x.id];
    return (f && f < x.created ? f : x.created || '0000') <= asOf; };
  for (const a of Object.values(db.accounts)) if (a) s.bal[a.id] = live(a) ? a.initial||0 : 0;
  for (const d of Object.values(db.debts)) if (d) { s.debt[d.id] = blankDebt(live(d) ? d.opening||0 : 0); s.debt[d.id].manual = d.method === 'manual'; }
  for (const t of list) if (!asOf || t.date <= asOf) apply(s, t);
  return s;
}
const reserved = (s, a) => Object.values(s.res[a]||{}).reduce((x,y)=>x+y, 0);
const goalReserved = (s, g) => Object.values(s.res).reduce((x,m)=>x+(m[g]||0), 0);
function totals(db, s) {
  let bank = 0, cash = 0, resv = 0;
  for (const a of Object.values(db.accounts)) if (a) {
    if (a.kind === 'cash') cash += s.bal[a.id]||0; else bank += s.bal[a.id]||0;
    resv += reserved(s, a.id);
  }
  let principal = 0, accrued = 0;
  for (const d of Object.values(db.debts)) if (d && s.debt[d.id]) { principal += s.debt[d.id].out; accrued += s.debt[d.id].accrued; }
  return {bank, cash, assets: bank+cash, reserved: resv, available: bank+cash-resv,
    debts: principal+accrued, principal, accrued, netWorth: bank+cash-principal-accrued};
}

/* Problems a change would introduce or make worse */
function violations(before, after, name) {
  const a = replay(before), b = replay(after), out = [];
  const worse = (x, y) => y < 0 && y < Math.min(0, x);
  for (const id of Object.keys(b.bal)) {
    const n = name('account', id), x = a.bal[id]||0, y = b.bal[id];
    if (worse(x, y)) out.push(['balance', id, -y, `Not enough money in ${n}. It would be short by `]);
    else if (worse(x - reserved(a,id), y - reserved(b,id))) out.push(['reserved', id, reserved(b,id)-y,
      `This would use money reserved for savings goals in ${n}. Withdraw from the goal first. Over by `]);
  }
  for (const [acc, m] of Object.entries(b.res)) for (const [g, v] of Object.entries(m))
    if (worse((a.res[acc]||{})[g]||0, v)) out.push(['goal', g, -v, `${name('goal',g)} does not hold that much in ${name('account',acc)}. Short by `]);
  for (const [id, d] of Object.entries(b.debt)) {
    const o = a.debt[id] || blankDebt(0);
    if (worse(o.out, d.out)) out.push(['principal', id, -d.out, `Principal is more than what is still owed on ${name('debt',id)}. Over by `]);
    if (worse(o.accrued, d.accrued)) out.push(['interest', id, -d.accrued, `Interest is more than the unpaid charges on ${name('debt',id)}. Over by `]);
  }
  return out;
}

const periodRate = d => (d.rate||0)/100 * (d.ratePer === 'year' ? 1 : 12) / PPY[d.freq];
function interestFor(d, st) {
  if (d.method === 'manual') return Math.max(0, st.accrued);
  if (st.out <= 0) return 0;
  if (d.method === 'fixed') return d.fixedInterest||0;
  if (d.method === 'flat') return Math.round((d.principal||0) * periodRate(d));
  return Math.round(st.out * periodRate(d));
}
function installmentFor(d) {
  if (d.installment) return d.installment;
  const P = d.opening||0, n = d.openingRemaining || d.count, r = periodRate(d);
  if (!n) return 0;
  if (d.method === 'diminishing') return r ? Math.round(P*r/(1-Math.pow(1+r,-n))) : Math.ceil(P/n);
  if (d.method === 'flat') return Math.ceil(P/n) + Math.round((d.principal||0)*r);
  if (d.method === 'fixed') return Math.ceil(P/n) + (d.fixedInterest||0);
  return Math.ceil(P/n);
}
function debtInfo(d, st, today) {
  const paidOff = st.out <= 0 && st.accrued <= 0;
  const remaining = paidOff ? 0 : d.openingRemaining ? Math.max(0, d.openingRemaining - st.done) : null;
  const next = paidOff ? null : occ(d.nextDue, d.freq, st.done, d.anchor) || d.nextDue;
  const inst = installmentFor(d), interest = interestFor(d, st);
  const last = remaining !== null && remaining <= 1;
  let due = paidOff ? 0 : last || !inst ? st.out + interest : Math.max(0, inst - st.partial);
  due = Math.min(due, st.out + interest);
  const interestDue = st.partial >= interest ? 0 : Math.min(due, interest - st.partial);
  const principalDue = Math.max(0, Math.min(st.out, due - interestDue));
  const status = paidOff ? 'Paid off' : next < today ? 'Overdue' : st.partial > 0 ? 'Partially paid'
    : diffDays(today, next) <= 7 ? 'Due soon' : 'Upcoming';
  return {paidOff, remaining, next, installment: inst, interest, monthlyInterest: perMonth(interest, d.freq),
    monthly: paidOff ? 0 : perMonth(inst || due, d.freq), due, interestDue, principalDue, status};
}

/* Unpaid bill occurrences from the first due date up to `until` */
function billDue(b, tx, until) {
  const out = [];
  if (!b.active) return out;
  for (let k = 0; k < 600; k++) {
    const due = occ(b.first, b.freq, k);
    if (!due || due > until) break;
    if (!tx['bill~'+b.id+'~'+due] && !(b.skipped||{})[due]) out.push(due);
  }
  return out;
}

/* Income / spending totals for a date range. Principal is never an expense. */
function flows(db, from, to) {
  const f = {income:0, paidExpense:0, credit:0, interest:0, fees:0, debtPaid:0, principal:0,
    byCat:{}, bySource:{}, byMethod:{}, byDay:{}};
  const add = (m, k, v) => { if (v) m[k] = (m[k]||0) + v; };
  for (const t of Object.values(db.tx)) {
    if (!t || t.date < from || t.date > to) continue;
    if (t.type === 'income') { f.income += t.cents; add(f.bySource, t.cat, t.cents); }
    if (t.type === 'expense' || t.type === 'charge') {
      if (t.type === 'expense') f.paidExpense += t.cents; else f.credit += t.cents;
      add(f.byCat, t.cat, t.cents); add(f.byMethod, t.method || 'Other', t.cents); add(f.byDay, t.date, t.cents);
    }
    if (t.type === 'debtpay') {
      f.debtPaid += t.cents; f.principal += t.principal; f.interest += t.interest; f.fees += t.fees;
      add(f.byCat, '_interest', t.interest + t.fees); add(f.byMethod, t.method || 'Other', t.interest + t.fees);
      add(f.byDay, t.date, t.interest + t.fees);
    }
  }
  f.expense = f.paidExpense + f.credit + f.interest + f.fees;
  f.cashFlow = f.income - f.paidExpense - f.debtPaid;
  return f;
}

/* "1,234.5" -> 123450 without floating point; null if invalid */
function parseMoney(v) {
  const m = String(v).replace(/[,\s₱]/g,'').match(/^(-?)(\d{0,11})(?:\.(\d{0,2}))?$/);
  if (!m || (!m[2] && !m[3])) return null;
  const c = Number(m[2]||0)*100 + Number((m[3]||'').padEnd(2,'0'));
  return m[1] ? -c : c;
}
const plain = c => (c < 0 ? '-' : '') + Math.floor(Math.abs(c)/100) + '.' + pad(Math.abs(c)%100);
const fmt = c => (c < 0 ? '−₱' : '₱') + Math.floor(Math.abs(c)/100).toLocaleString('en-US') + '.' + pad(Math.abs(c)%100);

return {pad, iso, addDays, diffDays, addMonths, monthEnd, occ, perMonth, replay, reserved, goalReserved, totals,
  violations, interestFor, installmentFor, debtInfo, billDue, flows, parseMoney, plain, fmt, byDate};
})();


/* Persistence: each person's records live in their own private area of the page database. */
const S = {docs:{}, ready:false, error:'', col:null, base:'', queue:{}, seq:0};
const clean = o => JSON.parse(JSON.stringify(o));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2,7);
async function connect(onChange) {
  const fail = m => { S.error = m; onChange(); };
  try {
    if (!window.host) return fail('The app did not load completely. Reload it.');
    const [db, user] = await Promise.all([host.use('db'), host.use('user')]);
    const id = user && await user.id();
    if (!db || !id) return fail('Storage is not available. Sign in again.');
    S.db = db; S.base = 'data/users/' + id; S.col = db.collection(S.base);
    const timer = setTimeout(() => { if (!S.ready) fail('Your records cannot be reached yet. Check your connection; this page keeps trying.'); }, 10000);
    S.col.onSnapshot(snap => {
      const docs = {};
      for (const d of snap.docs) docs[d.id] = clean(d.data().items || {});
      S.docs = docs;
      if (!snap.metadata.fromCache) { S.ready = true; S.error = ''; clearTimeout(timer); }
      onChange();
    }, e => { S.ready = false; fail('Lost the connection to your records (' + e.code + '). Check that your email is the one in the Firestore rules, then reload.'); });
  } catch (e) { fail('Storage could not start: ' + e.message); }
}
function chain(doc, job) {
  const p = (S.queue[doc] || Promise.resolve()).then(job);
  S.queue[doc] = p.catch(() => {});
  return p;
}
/* Write one record. A removed field is set to null because updates merge. */
function put(doc, id, obj) {
  if (!S.ready) return Promise.reject(new Error('Records are not loaded yet.'));
  const nulls = (next, old) => { if (next && old && typeof next === 'object') for (const k of Object.keys(old)) {
      if (!(k in next)) next[k] = null; else if (next[k] && typeof next[k] === 'object') nulls(next[k], old[k]); } return next; };
  return chain(doc, async () => {
    const existing = S.docs[doc], value = obj === null ? null : nulls(clean(obj), existing && existing[id]);
    const ref = S.col.doc(doc);
    await ref.update({items:{[id]:value}});
    (S.docs[doc] = S.docs[doc] || {})[id] = value;
  });
}
const putDoc = (doc, items) => chain(doc, async () => { await S.col.doc(doc).set({items:clean(items)}); S.docs[doc] = items; });
const dropDoc = doc => chain(doc, async () => { await S.col.doc(doc).delete(); delete S.docs[doc]; });
const receiptRef = id => S.db.doc(S.base + '/files/receipts/' + id);
/* New ledger records go to a month shard; a record stays in its shard when edited. */
function shardFor(date) {
  const base = 't-' + date.slice(0,7);
  for (let i = 0; ; i++) { const n = i ? base + '-' + i : base;
    if (!S.docs[n] || JSON.stringify(S.docs[n]).length < 200000) return n; }
}

const CATS = ['Food and Groceries','Transportation','Utilities','Shopping','Personal Care','Education','Medical Expenses','Household Expenses','Travel','Entertainment','Subscriptions','Dining','Pet Expenses','Other Expenses'];
const SOURCES = ['Basic Salary','Additional Teaching Load','Bonuses','Allowances','Freelance Income','Business Income','Other Income'];
const TRIP = ['US Tourist Visa Application','Round-trip Airfare','Hotel Accommodation','Food and Dining','Transportation','Shopping','Tourist Attractions','Travel Insurance','Emergency Fund','Miscellaneous Expenses'];
const DEBTCATS = ['Personal Loans','Bank Loans','Credit Card Debt','SPayLater','Installment Purchases','Borrowed Money','Other Debts'];
const BILLCATS = ['Tuition Fees','Electricity','Water','Internet','Subscriptions','Other Monthly Obligations'];
const METHODS = ['Cash','Bank Transfer','Debit Card','E-wallet','Other'];
const FREQ = {monthly:'Monthly', semimonthly:'Twice a month', biweekly:'Every 2 weeks', weekly:'Weekly', quarterly:'Quarterly', annual:'Yearly', once:'One time'};
const TYPES = {income:'Income', expense:'Expense', charge:'Credit purchase', deposit:'Deposit', withdrawal:'Withdrawal', transfer:'Internal transfer', adjust:'Balance adjustment', debtpay:'Debt payment', borrow:'Loan received', interest:'Interest charge', save:'Savings contribution', unsave:'Savings withdrawal'};
const today = () => { const d = new Date(); return `${d.getFullYear()}-${E.pad(d.getMonth()+1)}-${E.pad(d.getDate())}`; };

/* Everything the screens read, merged from stored records over the built-in starting set. */
function model() {
  const get = n => S.docs[n] || {};
  const merge = (def, doc) => { const o = {}; for (const [k,v] of Object.entries({...def, ...get(doc)})) if (v) o[k] = v; return o; };
  const names = (list, p) => Object.fromEntries(list.map((n,i) => [p+i, {id:p+i, name:n, order:i}]));
  const tx = {}, audit = [];
  for (const [n, items] of Object.entries(S.docs)) {
    if (n.startsWith('t-')) for (const [k,v] of Object.entries(items)) if (v) tx[k] = {...v, id:k, s:n};
    if (n.startsWith('audit-')) audit.push(...Object.values(items).filter(Boolean));
  }
  const t = today();
  return {tx, audit,
    accounts: merge({cash:{id:'cash', kind:'cash', name:'Cash on Hand', initial:0, created:t}}, 'accounts'),
    debts: merge({}, 'debts'), bills: merge({}, 'bills'), recur: merge({}, 'recur'),
    goals: merge({miami:{id:'miami', name:'MIAMI 2028 TRAVEL FUND', miami:true, protected:true, target:15000000, monthly:1000000, date:'2028-04-01', start:t.slice(0,7), hold:'', alloc:{}}}, 'goals'),
    cats: merge(names(CATS,'c'), 'cats'), sources: merge(names(SOURCES,'s'), 'sources'),
    budgets: merge({}, 'budgets'), settings: merge({}, 'settings')};
}

let M, ST, TODAY, page = 'home', period = {kind:'monthly', from:'', to:''}, txf = {q:'', type:'', acct:'', cat:'', sort:'date-desc', n:60}, budgetMonth = '', menu = false;
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = E.fmt;
const vals = o => Object.values(o);
const sortName = o => vals(o).sort((a,b) => (a.order??99)-(b.order??99) || a.name.localeCompare(b.name));
const nameOf = (kind, id) => {
  const m = {account:M.accounts, goal:M.goals, debt:M.debts}[kind], x = m && m[id];
  return x ? (kind === 'account' && x.bank ? x.bank + ' · ' + x.name : x.name) : '(removed)';
};
const catName = id => id === '_interest' ? 'Loan interest and fees' : M.cats[id]?.name || M.sources[id]?.name || 'Uncategorised';
const dateLabel = s => s ? new Date(s+'T00:00:00').toLocaleDateString('en-PH',{year:'numeric',month:'short',day:'numeric'}) : '—';
const monthLabel = ym => new Date(ym+'-01T00:00:00').toLocaleDateString('en-PH',{year:'numeric',month:'short'});
const btn = (act, label, cls='', arg='') => `<button type="button" class="${cls}" data-act="${act}" data-arg="${esc(arg)}">${label}</button>`;
const card = (title, body, extra='') => `<section class="card"><div class="head"><h2>${title}</h2>${extra}</div>${body}</section>`;
const empty = t => `<p class="muted">${t}</p>`;
const stat = (label, cents, cls='') => `<div class="stat"><span>${label}</span><strong class="${cls}">${typeof cents === 'number' ? fmt(cents) : cents}</strong></div>`;
const bar = (pct, color) => `<div class="bar" role="progressbar" aria-valuenow="${Math.round(pct)}" aria-valuemin="0" aria-valuemax="100"><i style="width:${Math.max(0,Math.min(100,pct))}%;${color?'background:var(--'+color+')':''}"></i></div>`;
const table = (head, rows) => `<div class="scroll"><table><tr>${head.map(h=>`<th class="${h[1]?'n':''}">${h[0]}</th>`).join('')}</tr>${rows.map(r=>`<tr>${r.map((c,i)=>`<td class="${head[i][1]?'n':''}">${c}</td>`).join('')}</tr>`).join('')}</table></div>`;

function range() {
  const t = TODAY, y = t.slice(0,4), m = t.slice(0,7);
  const k = period.kind;
  if (k === 'daily') return [t, t];
  if (k === 'weekly') { const dow = (new Date(t+'T00:00:00Z').getUTCDay()+6)%7, a = E.addDays(t,-dow); return [a, E.addDays(a,6)]; }
  if (k === 'quarterly') { const q = Math.floor((+m.slice(5)-1)/3)*3+1, a = `${y}-${E.pad(q)}-01`; return [a, E.addDays(E.addMonths(a,3),-1)]; }
  if (k === 'annual') return [y+'-01-01', y+'-12-31'];
  if (k === 'custom' && period.from && period.to && period.from <= period.to) return [period.from, period.to];
  return [m+'-01', E.monthEnd(m)];
}
const filterBar = () => `<div class="row filters"><select id="pk" aria-label="Period">${['daily','weekly','monthly','quarterly','annual','custom'].map(k=>`<option value="${k}" ${k===period.kind?'selected':''}>${{daily:'Today',weekly:'This week',monthly:'This month',quarterly:'This quarter',annual:'This year',custom:'Custom range'}[k]}</option>`).join('')}</select>${period.kind==='custom'?`<input type="date" id="pfrom" value="${period.from}" aria-label="From"><input type="date" id="pto" value="${period.to}" aria-label="To">`:''}<span class="muted">${dateLabel(range()[0])} – ${dateLabel(range()[1])}</span></div>`;

/* ---------- charts ---------- */
const short = c => { const v = Math.abs(c)/100, s = c<0?'−':''; return s + (v>=1e6 ? +(v/1e6).toFixed(1)+'M' : v>=1e3 ? +(v/1e3).toFixed(1)+'k' : +v.toFixed(0)); };
function chart(labels, series, line) {
  const W = 360, H = 170, L = 40, B = 22, T = 8;
  const all = series.flatMap(s=>s.data), max = Math.max(1, ...all), min = Math.min(0, ...all);
  if (!all.some(v=>v)) return empty('Nothing to chart yet. It fills in as you record transactions.');
  const y = v => T + (H-T-B) * (max-v)/(max-min), step = (W-L-4)/labels.length;
  let out = [max, (max+min)/2, min].map(v=>`<line x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${L-4}" y="${y(v)+4}" text-anchor="end">${short(v)}</text>`).join('');
  const every = Math.ceil(labels.length/6);
  labels.forEach((l,i) => { if (i%every===0) out += `<text x="${L+step*(i+.5)}" y="${H-6}" text-anchor="middle">${l}</text>`; });
  series.forEach((s,j) => {
    if (line) out += `<polyline fill="none" stroke="var(--${s.color})" stroke-width="2.5" points="${s.data.map((v,i)=>`${L+step*(i+.5)},${y(v)}`).join(' ')}"/>` + s.data.map((v,i)=>`<circle cx="${L+step*(i+.5)}" cy="${y(v)}" r="3" fill="var(--${s.color})"><title>${labels[i]}: ${fmt(v)}</title></circle>`).join('');
    else { const w = Math.min(18, step*.8/series.length); s.data.forEach((v,i) => { out += `<rect x="${L+step*(i+.5)-w*series.length/2+w*j}" y="${y(Math.max(v,0))}" width="${w}" height="${Math.abs(y(v)-y(0))}" fill="var(--${s.color})"><title>${labels[i]} ${s.name}: ${fmt(v)}</title></rect>`; }); }
  });
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${series.map(s=>s.name).join(' and ')} chart">${out}</svg><div class="legend">${series.map(s=>`<span><i style="background:var(--${s.color})"></i>${s.name}</span>`).join('')}</div>`;
}
const lastMonths = (end, n) => Array.from({length:n}, (_,i) => E.addMonths(end.slice(0,7)+'-01', i-n+1).slice(0,7));
function buckets([a,b]) {
  const days = E.diffDays(a,b)+1;
  if (days <= 31) { const n = Math.max(days,7), s = days < 7 ? E.addDays(b,-6) : a;
    return Array.from({length:n}, (_,i) => { const d = E.addDays(s,i); return [d,d,d.slice(8)]; }); }
  const out = [];
  for (let d = a.slice(0,7)+'-01'; d <= b; d = E.addMonths(d,1)) out.push([d < a ? a : d, E.monthEnd(d.slice(0,7)) > b ? b : E.monthEnd(d.slice(0,7)), new Date(d+'T00:00:00').toLocaleDateString('en',{month:'short'})]);
  return out.slice(-24);
}
function catBars(byCat) {
  const rows = Object.entries(byCat).sort((a,b)=>b[1]-a[1]), total = rows.reduce((s,r)=>s+r[1],0);
  if (!total) return empty('No spending in this period.');
  return rows.map(([k,v],i) => `<div class="head"><span>${esc(catName(k))}</span><span>${fmt(v)} <span class="muted">${(v/total*100).toFixed(1)}%</span></span></div>${bar(v/total*100,'c'+(i%8+1))}`).join('');
}

/* ---------- reminders, goals, budgets ---------- */
function upcoming(days) {
  const until = E.addDays(TODAY, days), out = [];
  for (const b of vals(M.bills)) for (const due of E.billDue(b, M.tx, until)) out.push({kind:'bill', id:b.id, name:b.name, due, cents:b.cents});
  for (const d of vals(M.debts)) { const i = E.debtInfo(d, ST.debt[d.id], TODAY);
    if (!i.paidOff && i.next <= until) out.push({kind:'debt', id:d.id, name:d.name, due:i.next, cents:i.due}); }
  return out.sort((a,b)=>a.due.localeCompare(b.due));
}
function dueTag(due) {
  const n = E.diffDays(TODAY, due);
  const [t,c] = n < 0 ? [`Overdue ${-n} day${n<-1?'s':''}`,'late'] : n === 0 ? ['Due today','late'] : n === 1 ? ['Due tomorrow','warn'] : n <= 3 ? [`Due in ${n} days`,'warn'] : n <= 7 ? [`Due in ${n} days`,'warn'] : [`In ${n} days`,'muted'];
  return `<span class="pill ${c}">${t}</span>`;
}
const upcomingList = items => items.length ? `<div class="list">${items.map(u=>`<div class="item"><div>${esc(u.name)}<small>${dateLabel(u.due)} · ${u.kind==='debt'?'Debt':'Bill'}</small>${dueTag(u.due)}</div><div><b>${fmt(u.cents)}</b><br>${u.kind==='debt'?btn('pay',"Record payment",'small',u.id):btn('paybill','Mark paid','small',u.id+'|'+u.due)}</div></div>`).join('')}</div>` : empty('Nothing due. Add bills or debts to get reminders here.');
function incomeDue() {
  const out = [];
  for (const r of vals(M.recur)) for (let k = 0; k < 120; k++) { const due = E.occ(r.first, r.freq, k); if (!due || due > TODAY) break;
    if (!M.tx['rec~'+r.id+'~'+due] && !(r.skipped||{})[due]) out.push({r, due}); }
  return out;
}
const incomeDueCard = () => { const d = incomeDue(); return d.length ? card('Income to confirm', `<div class="list">${d.map(({r,due})=>`<div class="item"><div>${esc(r.name)}<small>Expected ${dateLabel(due)}</small></div><div><b class="income">${fmt(r.cents)}</b><br>${btn('recv','Received','small primary',r.id+'|'+due)} ${btn('skipinc','Skip','small',r.id+'|'+due)}</div></div>`).join('')}</div>`) : ''; };

function goalInfo(g) {
  const x = ST.goal[g.id] || {in:0,out:0,spent:0}, now = E.goalReserved(ST, g.id), saved = x.in - x.out;
  const remaining = Math.max(0, g.target - saved), pct = g.target ? saved/g.target*100 : 0;
  const byMonth = {};
  for (const t of vals(M.tx)) if (t.goalId === g.id && (t.type==='save'||t.type==='unsave')) byMonth[t.date.slice(0,7)] = (byMonth[t.date.slice(0,7)]||0) + (t.type==='save'?t.cents:-t.cents);
  const months = [], end = TODAY.slice(0,7);
  const first = [g.start, ...Object.keys(byMonth)].filter(Boolean).sort()[0] || end;
  for (let m = first; m <= end; m = E.addMonths(m+'-01',1).slice(0,7)) months.push(m);
  const avg = months.length && Object.keys(byMonth).length ? Math.round(saved/months.length) : 0;
  const missed = g.monthly ? months.filter(m => m < end && m >= (g.start||first) && (byMonth[m]||0) < g.monthly) : [];
  const rate = avg > 0 ? avg : g.monthly;
  const done = !remaining, projected = done ? null : rate > 0 ? E.addMonths(end+'-01', Math.ceil(remaining/rate) - ((byMonth[end]||0) > 0 ? 0 : 1)).slice(0,7) : null;
  const left = g.date ? Math.max(1, (+g.date.slice(0,4) - +end.slice(0,4))*12 + +g.date.slice(5,7) - +end.slice(5,7) + ((byMonth[end]||0) >= g.monthly && g.monthly ? -1 : 0)) : 0;
  return {saved, now, spent:x.spent, remaining, pct, byMonth, months, avg, missed, projected, done, needed: g.date && remaining ? Math.ceil(remaining/left) : 0};
}
function goalSummary(g) {
  const i = goalInfo(g);
  return `<div class="head"><b>${esc(g.name)}</b><span>${i.pct.toFixed(1)}%</span></div>${bar(i.pct)}<div class="muted">${fmt(i.saved)} of ${fmt(g.target)}${g.date?' · by '+monthLabel(g.date.slice(0,7)):''}</div>`;
}
function budgetFor(month) {
  const k = Object.keys(M.budgets).filter(m => m <= month).sort().pop();
  return {limits: k ? M.budgets[k].limits || {} : {}, from:k};
}
function budgetRows(month) {
  const {limits} = budgetFor(month), used = E.flows(M, month+'-01', E.monthEnd(month)).byCat;
  return Object.entries(limits).filter(([c,v]) => v && M.cats[c]).map(([c,v]) => {
    const u = used[c]||0, p = u/v*100;
    const level = p > 100 ? ['Over budget','late'] : p >= 90 ? ['90% used','late'] : p >= 75 ? ['75% used','warn'] : p >= 50 ? ['50% used','warn'] : null;
    return {cat:c, limit:v, used:u, pct:p, level};
  });
}
const budgetHtml = rows => rows.map(r => `<div class="head"><span>${esc(catName(r.cat))} ${r.level?`<span class="pill ${r.level[1]}">${r.level[0]}</span>`:''}</span><span>${r.pct.toFixed(0)}%</span></div>${bar(r.pct, r.level? r.level[1] : 'done')}<div class="muted">${fmt(r.used)} of ${fmt(r.limit)} · ${r.limit>=r.used?fmt(r.limit-r.used)+' left':fmt(r.used-r.limit)+' over'}</div>`).join('');

/* ---------- transaction rows ---------- */
function txText(t) {
  const a = id => id ? esc(nameOf('account', id)) : '';
  const title = t.desc || (t.type==='income' ? catName(t.cat) : t.debtId ? nameOf('debt',t.debtId) : t.goalId ? nameOf('goal',t.goalId) : TYPES[t.type]);
  const route = [a(t.from), a(t.to)].filter(Boolean).join(' → ');
  return {title, route};
}
function txAmount(t) {
  if (t.type==='income') return [fmt(t.cents),'income','+'];
  if (t.type==='expense'||t.type==='charge') return [fmt(t.cents),'expense','−'];
  if (t.type==='debtpay'||t.type==='interest'||t.type==='borrow') return [fmt(t.cents),'debt',''];
  if (t.type==='save'||t.type==='unsave') return [fmt(t.cents),'save',''];
  if (t.type==='adjust') return [fmt(t.delta),'muted', t.delta>0?'+':''];
  return [fmt(t.cents),'',''];
}
const txList = (list, actions=true) => list.length ? `<div class="list">${list.map(t => { const x = txText(t), [v,c,sg] = txAmount(t);
  return `<div class="item"><div>${esc(x.title)}<small>${dateLabel(t.date)} · ${TYPES[t.type]}${t.cat?' · '+esc(catName(t.cat)):''}${x.route?' · '+x.route:''}${t.type==='debtpay'?` · principal ${fmt(t.principal)}, interest ${fmt(t.interest)}, fees ${fmt(t.fees)}`:''}${t.notes?' · '+esc(t.notes):''}</small></div><div><b class="${c}">${sg}${v}</b>${actions?`<br>${t.receipt?btn('receipt','Receipt','small',t.id):''} ${btn('edittx','Edit','small',t.id)} ${btn('deltx','Delete','small danger',t.id)}`:''}</div></div>`; }).join('')}</div>` : empty('No transactions here yet.');
const sortedTx = () => vals(M.tx).sort((a,b) => E.byDate(b,a));

const PAGES = [['home','Dashboard'],['accounts','Bank and cash'],['expenses','Expenses'],['income','Income'],['debts','Debts and loans'],['bills','Bills and reminders'],['miami','Miami 2028 fund'],['goals','Savings goals'],['budgets','Budgets'],['tx','All transactions'],['reports','Reports'],['settings','Backup and settings']];
const VIEW = {
home() {
  const T = E.totals(M, ST), r = range(), f = E.flows(M, ...r), bk = buckets(r);
  const fl = bk.map(([a,b]) => E.flows(M,a,b));
  const months = lastMonths(r[1] < TODAY ? r[1] : TODAY, 6);
  const hist = months.map(m => E.totals(M, E.replay(M, m === TODAY.slice(0,7) ? TODAY : E.monthEnd(m))));
  const ml = months.map(m => new Date(m+'-01T00:00:00').toLocaleDateString('en',{month:'short'}));
  const obligations = vals(M.debts).reduce((s,d) => s + E.debtInfo(d, ST.debt[d.id], TODAY).monthly, 0);
  const alerts = budgetRows(TODAY.slice(0,7)).filter(b => b.level);
  const up = upcoming(30), isNew = !vals(M.tx).length && vals(M.accounts).every(a => !a.initial) && !vals(M.debts).length;
  return `${isNew?card('Start here', `<p>Enter what you have today. Each step is saved to your account.</p><div class="row">${btn('editacct','1. Set cash on hand','primary','cash')}${btn('addacct','2. Add a bank account')}${btn('adddebt','3. Add a debt')}${btn('editgoal','4. Check the Miami fund','','miami')}</div>`):''}
  ${filterBar()}
  <div class="hero"><span>Net worth today</span><strong>${fmt(T.netWorth)}</strong><span>${fmt(T.assets)} in assets less ${fmt(T.debts)} owed</span></div>
  <div class="stats">${stat('Total assets',T.assets)}${stat('Total savings (bank + cash)',T.assets,'save')}${stat('Cash in bank and e-wallets',T.bank)}${stat('Cash on hand',T.cash)}${stat('Available balance',T.available)}${stat('Reserved savings',T.reserved,'save')}${stat('Outstanding debts',T.debts,'debt')}</div>
  <h2>${{daily:'Today',weekly:'This week',monthly:'Monthly summary',quarterly:'This quarter',annual:'This year',custom:'Selected range'}[period.kind]}</h2>
  <div class="stats">${stat('Income',f.income,'income')}${stat('Expenses',f.expense,'expense')}${stat('Debt payments',f.debtPaid,'debt')}${stat('Cash flow',f.cashFlow,f.cashFlow<0?'late':'done')}${stat('Monthly debt obligations',obligations,'debt')}</div>
  <p class="muted">Cash flow is income, less expenses paid from your accounts, less debt payments. Expenses include credit purchases, loan interest and fees, never loan principal.</p>
  ${alerts.length?card('Budget alerts this month', budgetHtml(alerts)):''}
  <div class="grid">
  ${incomeDueCard()}
  ${card('Upcoming payments and debt due dates', upcomingList(up.slice(0,8)))}
  ${card('Income versus expenses', chart(bk.map(b=>b[2]), [{name:'Income',color:'income',data:fl.map(x=>x.income)},{name:'Expenses',color:'expense',data:fl.map(x=>x.expense)}]))}
  ${card('Savings growth', chart(ml, [{name:'Money in accounts',color:'save',data:hist.map(h=>h.assets)}], true))}
  ${card('Debt reduction', chart(ml, [{name:'Total owed',color:'debt',data:hist.map(h=>h.debts)}], true))}
  ${card('Monthly spending', (()=>{const ms=lastMonths(TODAY,6); return chart(ml.length?ms.map(m=>new Date(m+'-01T00:00:00').toLocaleDateString('en',{month:'short'})):[], [{name:'Expenses',color:'expense',data:ms.map(m=>E.flows(M,m+'-01',E.monthEnd(m)).expense)}]);})())}
  ${card('Expense categories', catBars(f.byCat))}
  ${card('Savings goals', sortName(M.goals).map(goalSummary).join(''))}
  ${card('Recent transactions', txList(sortedTx().slice(0,6), false), btn('go','See all','small','tx'))}
  </div>`;
},
accounts() {
  const list = vals(M.accounts), T = E.totals(M, ST);
  const one = a => { const res = E.reserved(ST,a.id), b = ST.bal[a.id]||0;
    const hist = sortedTx().filter(t => t.from===a.id || t.to===a.id);
    const sum = f => hist.filter(f).reduce((s,t)=>s+t.cents,0);
    const cash = a.kind==='cash' ? `<dl><div><dt>Cash received</dt><dd>${fmt(sum(t=>t.to===a.id && t.type!=='adjust' && t.from!==a.id))}</dd></div><div><dt>Cash withdrawn (from bank)</dt><dd>${fmt(sum(t=>t.to===a.id && t.from && t.from!==a.id && M.accounts[t.from]?.kind!=='cash'))}</dd></div><div><dt>Cash expenses</dt><dd>${fmt(sum(t=>t.type==='expense'&&t.from===a.id))}</dd></div><div><dt>Deposits to bank</dt><dd>${fmt(sum(t=>t.from===a.id && t.to && t.to!==a.id && M.accounts[t.to]?.kind!=='cash'))}</dd></div></dl>` : '';
    return card(`${a.bank?esc(a.bank)+' · ':''}${esc(a.name)}${a.archived?' (archived)':''}`, `<strong style="font-size:24px">${fmt(b)}</strong><div class="muted">${a.kind==='cash'?'Physical cash':esc(a.type||(a.kind==='ewallet'?'E-wallet':'Bank account'))}${a.last4?' · •••• '+esc(a.last4):''} · opened ${dateLabel(a.created)} · initial ${fmt(a.initial||0)}</div>${res?`<div class="save">${fmt(res)} reserved for goals · ${fmt(b-res)} unallocated</div>`:''}${a.notes?`<div class="muted">${esc(a.notes)}</div>`:''}${cash}
    <div class="row">${btn('deposit',a.kind==='cash'?'Receive cash':'Deposit','small',a.id)}${btn('withdraw',a.kind==='cash'?'Take out / deposit to bank':'Withdraw','small',a.id)}${btn('transfer','Transfer','small',a.id)}${btn('adjust',a.kind==='cash'?'Update cash count':'Correct balance','small',a.id)}${btn('history',`History (${hist.length})`,'small',a.id)}${btn('editacct','Edit','small',a.id)}${a.id!=='cash'&&!hist.length?btn('delacct','Delete','small danger',a.id):''}</div>`); };
  return `<div class="stats">${stat('Cash in bank and e-wallets',T.bank)}${stat('Cash on hand',T.cash)}${stat('Total cash available',T.assets)}${stat('Not reserved for goals',T.available,'save')}</div>
  <div class="row">${btn('addacct','Add bank or e-wallet account','primary')}${btn('transfer','Transfer between accounts')}</div><div class="grid">${list.map(one).join('')}</div>`;
},
expenses() {
  const r = range(), f = E.flows(M, ...r), list = sortedTx().filter(t => (t.type==='expense'||t.type==='charge') && t.date>=r[0] && t.date<=r[1]);
  return `<div class="row">${btn('expense','Add expense','primary')}</div>${filterBar()}
  <div class="stats">${stat('Total expenses',f.expense,'expense')}${stat('Paid from accounts',f.paidExpense)}${stat('Bought on credit',f.credit)}${stat('Loan interest and fees',f.interest+f.fees)}</div>
  <div class="grid">${card('By category', catBars(f.byCat))}${card('By payment method', Object.keys(f.byMethod).length?table([['Method'],['Amount',1]], Object.entries(f.byMethod).map(([k,v])=>[esc(k),fmt(v)])):empty('No spending in this period.'))}
  ${card('Expenses', txList(list))}
  ${card('Categories', `<div class="list">${sortName(M.cats).map(c=>`<div class="item"><div>${esc(c.name)}</div><div>${btn('editcat','Rename','small','cats|'+c.id)} ${btn('delcat','Remove','small danger','cats|'+c.id)}</div></div>`).join('')}</div>`, btn('editcat','Add category','small','cats|'))}</div>`;
},
income() {
  const r = range(), f = E.flows(M, ...r), ms = lastMonths(TODAY, 6);
  return `<div class="row">${btn('income','Add income','primary')}${btn('editrec','Add recurring income')}</div>${filterBar()}
  <div class="stats">${stat('Income in period',f.income,'income')}${stat('Income this month',E.flows(M,TODAY.slice(0,7)+'-01',E.monthEnd(TODAY.slice(0,7))).income,'income')}</div>
  <div class="grid">${incomeDueCard()}
  ${card('By source', Object.keys(f.bySource).length?table([['Source'],['Amount',1]], Object.entries(f.bySource).map(([k,v])=>[esc(catName(k)),fmt(v)])):empty('No income in this period.'))}
  ${card('Income trend', chart(ms.map(monthLabel).map(s=>s.split(' ')[0]), [{name:'Income',color:'income',data:ms.map(m=>E.flows(M,m+'-01',E.monthEnd(m)).income)}]))}
  ${card('Recurring income', vals(M.recur).length?`<div class="list">${vals(M.recur).map(x=>`<div class="item"><div>${esc(x.name)}<small>${FREQ[x.freq]} from ${dateLabel(x.first)} · into ${esc(nameOf('account',x.to))}</small></div><div><b class="income">${fmt(x.cents)}</b><br>${btn('editrec','Edit','small',x.id)} ${btn('delrec','Delete','small danger',x.id)}</div></div>`).join('')}</div>`:empty('Add your salary here. On each pay date it appears for you to confirm with one tap.'))}
  ${card('Income records', txList(sortedTx().filter(t=>t.type==='income'&&t.date>=r[0]&&t.date<=r[1])))}
  ${card('Income sources', `<div class="list">${sortName(M.sources).map(c=>`<div class="item"><div>${esc(c.name)}</div><div>${btn('editcat','Rename','small','sources|'+c.id)} ${btn('delcat','Remove','small danger','sources|'+c.id)}</div></div>`).join('')}</div>`, btn('editcat','Add source','small','sources|'))}</div>`;
},
debts() {
  const list = vals(M.debts), info = list.map(d => [d, ST.debt[d.id], E.debtInfo(d, ST.debt[d.id], TODAY)]);
  const sum = f => info.reduce((s,x)=>s+f(x),0);
  const pays = sortedTx().filter(t=>t.type==='debtpay');
  return `<div class="row">${btn('adddebt','Add debt or loan','primary')}</div>
  <div class="stats">${stat('Outstanding',sum(x=>x[1].out+x[1].accrued),'debt')}${stat('Monthly obligations',sum(x=>x[2].monthly))}${stat('Principal paid here',sum(x=>x[1].paidP),'done')}${stat('Interest paid here',sum(x=>x[1].paidI))}</div>
  <div class="grid">${info.map(([d,s,i]) => { const total = (d.opening||0) + s.charged, paidPct = d.principal||total ? Math.max(0,(1-(s.out)/Math.max(d.principal||0,total))*100) : 0;
    return card(`${esc(d.name)}`, `<span class="pill ${i.status==='Overdue'?'late':i.status==='Paid off'?'done':i.status==='Upcoming'?'muted':'warn'}">${i.status}</span> <span class="muted">${esc(d.creditor||'')} · ${esc(d.cat)}</span>
    <dl><div><dt>Original amount</dt><dd>${fmt(d.originalLoan||d.principal||0)}</dd></div><div><dt>Remaining principal</dt><dd class="debt">${fmt(s.out)}</dd></div><div><dt>Payment per period</dt><dd>${fmt(i.installment)}</dd></div><div><dt>Monthly interest</dt><dd>${fmt(i.monthlyInterest)}</dd></div><div><dt>Next principal portion</dt><dd>${fmt(i.principalDue)}</dd></div><div><dt>Next interest portion</dt><dd>${fmt(i.interestDue)}</dd></div><div><dt>Next due date</dt><dd>${dateLabel(i.next)}</dd></div><div><dt>Interest method</dt><dd>${{flat:'Flat rate',diminishing:'Diminishing balance',fixed:'Fixed amount',manual:'Manual charges'}[d.method]||'—'}${(d.method==='flat'||d.method==='diminishing')?' '+(+d.rate||0)+'% per '+(d.ratePer==='year'?'year':'month'):''}</dd></div><div><dt>Maturity date</dt><dd>${dateLabel(d.maturity)}</dd></div><div><dt>Installments left</dt><dd>${i.remaining ?? '—'}${d.count?' of '+d.count:''}</dd></div>${s.accrued?`<div><dt>Unpaid interest charges</dt><dd class="late">${fmt(s.accrued)}</dd></div>`:''}</dl>
    ${bar(paidPct,'debt')}<div class="muted">${paidPct.toFixed(1)}% of principal cleared</div>
    <div class="row">${btn('pay','Record payment','small primary',d.id)}${d.method==='manual'?btn('charge_i','Add interest charge','small',d.id):''}${btn('borrow','Add to balance','small',d.id)}${btn('dhistory','History','small',d.id)}${btn('editdebt','Edit','small',d.id)}${btn('deldebt','Delete','small danger',d.id)}</div>`); }).join('') || card('No debts recorded', empty('Add each loan, card balance or SPayLater plan with what you still owe today.'))}</div>
  ${list.length?card('All payments', pays.length?debtHistory(pays):empty('No payments recorded yet.')):''}`;
},
bills() {
  const up = upcoming(60);
  return `<div class="row">${btn('editbill','Add bill','primary')}${btn('ics','Add reminders to phone calendar')}</div>
  <p class="muted">This page cannot send notifications. The calendar file gives you phone alerts 7, 3 and 1 day before, and on the due date. Loans and SPayLater plans are added under Debts and show up here automatically, so enter them only once.</p>
  <div class="grid">${card('Overdue and next 60 days', upcomingList(up))}
  ${card('Your bills', vals(M.bills).length?`<div class="list">${vals(M.bills).map(b=>{const paid=sortedTx().filter(t=>t.billId===b.id); const next=E.billDue(b,M.tx,E.addMonths(TODAY,14))[0];
    return `<div class="item"><div>${esc(b.name)}<small>${esc(b.cat)} · ${FREQ[b.freq]} · ${esc(b.method||'')} ${b.account?'· '+esc(nameOf('account',b.account)):''}</small><small>${next?'Next '+dateLabel(next):b.active?'Settled':'Paused'} · ${paid.length} paid${paid[0]?', last '+dateLabel(paid[0].date):''}</small><span class="pill ${next&&next<TODAY?'late':next?'muted':'done'}">${next&&next<TODAY?'Overdue':next?'Unpaid':'Paid'}</span></div><div><b>${fmt(b.cents)}</b><br>${next?btn('skipbill','Skip next','small',b.id+'|'+next):''} ${btn('editbill','Edit','small',b.id)} ${btn('delbill','Delete','small danger',b.id)}</div></div>`;}).join('')}</div>`:empty('Add electricity, water, internet, tuition and subscriptions.'))}
  ${card('Payment history', txList(sortedTx().filter(t=>t.billId)))}</div>`;
},
miami() {
  const g = M.goals.miami, i = goalInfo(g);
  const spentBy = {}; for (const t of vals(M.tx)) if (t.goalId==='miami' && (t.type==='expense'||t.type==='charge')) spentBy[t.travelCat||'9'] = (spentBy[t.travelCat||'9']||0)+t.cents;
  const rows = TRIP.map((n,k) => ({n, k, b:(g.alloc||{})[k]||0, s:spentBy[k]||0}));
  const B = rows.reduce((s,r)=>s+r.b,0), Sp = rows.reduce((s,r)=>s+r.s,0);
  return `<div class="hero"><span>${esc(g.name)} · travel in ${monthLabel(g.date.slice(0,7))}</span><strong>${fmt(i.saved)}</strong><span>${i.pct.toFixed(1)}% of ${fmt(g.target)}</span></div>${bar(i.pct)}
  <div class="row">${btn('save','Add contribution','primary','miami')}${btn('unsave','Withdraw','','miami')}${btn('tripexp','Record travel expense')}${btn('editgoal','Edit fund settings','','miami')}</div>
  <div class="stats">${stat('Target',g.target)}${stat('Monthly target',g.monthly)}${stat('Still to save',i.remaining)}${stat('In the fund now',i.now,'save')}${stat('Projected completion', i.done?'Reached':i.projected?monthLabel(i.projected):'—')}${stat('Needed per month for your date', i.needed)}${stat('Average monthly contribution',i.avg)}${stat('Travel expenses',Sp,'expense')}${stat('Remaining travel budget',B-Sp)}</div>
  <p class="muted">${g.hold?'Contributions move money into '+esc(nameOf('account',g.hold))+'.':'Contributions stay in the source account and are marked as reserved, so your total assets do not change.'} Projection uses ${i.avg>0?'your average so far':'the monthly target'}.</p>
  <div class="grid">${card('Travel budget', table([['Item'],['Budget',1],['Spent',1],['Left',1],['Used',1],['']], rows.map(r=>[esc(r.n),fmt(r.b),fmt(r.s),`<span class="${r.b-r.s<0?'late':''}">${fmt(r.b-r.s)}</span>`,r.b?(r.s/r.b*100).toFixed(0)+'%':'—',btn('alloc','Edit','small',r.k)]))+`<div class="head"><b>Total budget ${fmt(B)}</b><span class="muted">${B>g.target?fmt(B-g.target)+' above target':fmt(g.target-B)+' of target not allocated'}</span></div>`)}
  ${card('Monthly contributions', chart(i.months.slice(-8).map(m=>monthLabel(m).split(' ')[0]), [{name:'Net contributed',color:'save',data:i.months.slice(-8).map(m=>i.byMonth[m]||0)}]) + `<p>${i.missed.length?`<span class="late">Missed monthly target: ${i.missed.map(monthLabel).join(', ')}</span>`:'No missed months so far.'}</p>`)}
  ${card('Fund history', txList(sortedTx().filter(t=>t.goalId==='miami')))}</div>`;
},
goals() {
  const list = sortName(M.goals).filter(g=>!g.miami);
  return `<div class="row">${btn('editgoal','Add savings goal','primary')}</div><p class="muted">Goals set aside money you already have. The Miami fund has its own page.</p><div class="grid">${list.map(g => { const i = goalInfo(g);
    return card(esc(g.name), `${goalSummary(g)}<dl><div><dt>Current savings</dt><dd class="save">${fmt(i.now)}</dd></div><div><dt>Monthly contribution</dt><dd>${fmt(g.monthly||0)}</dd></div><div><dt>Projected</dt><dd>${i.done?'Reached':i.projected?monthLabel(i.projected):'—'}</dd></div><div><dt>Needed per month</dt><dd>${i.needed?fmt(i.needed):'—'}</dd></div></dl><div class="row">${btn('save','Contribute','small primary',g.id)}${btn('unsave','Withdraw','small',g.id)}${btn('spendgoal','Spend from goal','small',g.id)}${btn('ghistory','History','small',g.id)}${btn('editgoal','Edit','small',g.id)}${btn('delgoal','Delete','small danger',g.id)}</div>`); }).join('') || card('No other goals yet', empty('Try an emergency fund, a gadget or tuition.'))}</div>`;
},
budgets() {
  const m = budgetMonth || TODAY.slice(0,7), rows = budgetRows(m), b = budgetFor(m);
  return `<div class="row filters"><input type="month" id="bm" value="${m}" aria-label="Budget month">${btn('budget','Set limits for this month','primary')}</div>
  ${b.from && b.from!==m?`<p class="muted">Using the limits set in ${monthLabel(b.from)}. Changing them here affects ${monthLabel(m)} onward.</p>`:''}
  <div class="stats">${stat('Budgeted',rows.reduce((s,r)=>s+r.limit,0))}${stat('Spent in budgeted categories',rows.reduce((s,r)=>s+r.used,0),'expense')}</div>
  ${card(monthLabel(m), rows.length?budgetHtml(rows):empty('No limits set. Add a limit per category to get alerts at 50%, 75%, 90% and over budget.'))}`;
},
tx() {
  let list = vals(M.tx).filter(t => { const x = txText(t);
    return (!txf.type||t.type===txf.type) && (!txf.acct||t.from===txf.acct||t.to===txf.acct) && (!txf.cat||t.cat===txf.cat) &&
      (!txf.q || [t.id,x.title,t.notes,t.purpose,catName(t.cat),TYPES[t.type],E.plain(t.cents||0),t.date,nameOf('account',t.from),nameOf('account',t.to)].join(' ').toLowerCase().includes(txf.q.toLowerCase())); });
  const [k,dir] = txf.sort.split('-');
  list.sort((a,b) => (k==='date'?E.byDate(a,b):(a.cents||0)-(b.cents||0)) * (dir==='asc'?1:-1));
  const opt = (v,l,c) => `<option value="${esc(v)}" ${v===c?'selected':''}>${esc(l)}</option>`;
  return `<div class="grid"><label>Search<input id="q" value="${esc(txf.q)}" placeholder="Name, note, amount, ID"></label>
  <label>Type<select data-f="type">${opt('','All types',txf.type)}${Object.entries(TYPES).map(([v,l])=>opt(v,l,txf.type)).join('')}</select></label>
  <label>Account<select data-f="acct">${opt('','All accounts',txf.acct)}${vals(M.accounts).map(a=>opt(a.id,nameOf('account',a.id),txf.acct)).join('')}</select></label>
  <label>Category<select data-f="cat">${opt('','All categories',txf.cat)}${[...sortName(M.cats),...sortName(M.sources)].map(c=>opt(c.id,c.name,txf.cat)).join('')}</select></label>
  <label>Sort<select data-f="sort">${opt('date-desc','Newest first',txf.sort)}${opt('date-asc','Oldest first',txf.sort)}${opt('amt-desc','Largest first',txf.sort)}${opt('amt-asc','Smallest first',txf.sort)}</select></label></div>
  ${card(`${list.length} transaction${list.length===1?'':'s'}`, txList(list.slice(0,txf.n)) + (list.length>txf.n?btn('more','Show more'):''))}
  ${card('Correction log', M.audit.length?`<div class="list">${M.audit.sort((a,b)=>b.at.localeCompare(a.at)).slice(0,50).map(a=>`<div class="item"><div>${esc(a.action)}: ${esc(a.what)}<small>${new Date(a.at).toLocaleString('en-PH')} · ID ${esc(a.ref)}</small><small>${esc(a.detail)}</small></div></div>`).join('')}</div>`:empty('Edits and deletions are logged here.'))}`;
},
reports() {
  const rep = report();
  return `${filterBar()}<div class="row">${btn('exp_xlsx','Export Excel','primary')}${btn('exp_pdf','Export PDF')}${btn('exp_csv','Export CSV (transactions)')}</div>
  <p class="muted">Pick “This month”, “This quarter”, “This year” or a custom range, then export. Balances are as of the end of the range, or today if earlier.</p>
  <div class="grid">${rep.map(s=>card(s.title, s.rows.length?table(s.head.map((h,i)=>[h,i>0]), s.rows.map(r=>r.map((c,i)=>i>0&&typeof c==='number'?(s.pct===i?c.toFixed(1)+'%':fmt(c)):esc(c)))):empty('No data for this period.'))).join('')}</div>`;
},
settings() {
  return `${card('Backup and recovery', `<p>A backup is one file holding all your accounts, records and settings${''}. Keep a copy in Google Drive or email it to yourself.</p><div class="row">${btn('backup','Download backup','primary')}${btn('restore','Restore from backup')}</div><input type="file" id="restorefile" accept="application/json,.json" hidden><p class="muted">${M.settings.lastBackup?'Last backup '+dateLabel(M.settings.lastBackup.date):'No backup taken yet.'} Receipt photos are included.</p>`)}
  ${card('Appearance', `<div class="row">${btn('theme','Match device','','')}${btn('theme','Light','','light')}${btn('theme','Dark','','dark')}</div>`)}
  ${card('Privacy', `<p>Your records are stored in your own Firebase project, readable only with your Google sign-in. A copy is kept on this device for offline use; sign out to remove it. Only the last 4 digits of an account number are kept, and no banking passwords are asked for.</p>`)}
  ${card('Erase everything', `<p>Removes every record you have entered. Download a backup first.</p>${btn('wipe','Erase all my data','danger')}`)}`;
}};
const debtHistory = pays => table([['Date'],['Debt'],['Paid',1],['Principal',1],['Interest',1],['Fees',1],['Method'],['Balance after',1],['Status']], pays.map(t => {
  const after = E.replay({...M, tx:Object.fromEntries(vals(M.tx).filter(x=>E.byDate(x,t)<0||x.id===t.id).map(x=>[x.id,x]))}).debt[t.debtId];
  return [dateLabel(t.date), esc(nameOf('debt',t.debtId)), fmt(t.cents), fmt(t.principal), fmt(t.interest), fmt(t.fees), esc((t.method||'')+' · '+nameOf('account',t.from)), fmt(after?after.out:0), t.completes?'Installment paid':'Partial or extra'];
}));
function report() {
  const [a,b] = range(), f = E.flows(M,a,b), asOf = b < TODAY ? b : TODAY, s = E.replay(M, asOf), T = E.totals(M, s);
  const months = lastMonths(asOf, 6), sec = (title, head, rows, extra) => ({title, head, rows, ...extra});
  const two = o => Object.entries(o).map(([k,v])=>[k,v]);
  const cats = two(f.byCat).sort((x,y)=>y[1]-x[1]).map(([k,v])=>[catName(k),v]);
  let travel = 0; for (const g of vals(M.goals)) if (g.miami) travel = E.goalReserved(s,g.id);
  const inPeriodPrincipal = f.principal;
  return [
    sec('Summary',['Measure','Amount'],[['Total income',f.income],['Total expenses',f.expense],['Debt payments',f.debtPaid],['Cash flow',f.cashFlow]]),
    sec('Income by source',['Source','Amount'],two(f.bySource).map(([k,v])=>[catName(k),v])),
    sec('Expenses by category',['Category','Amount'],cats),
    sec('Expenses by payment method',['Method','Amount'],two(f.byMethod)),
    sec('Daily spending',['Date','Amount'],two(f.byDay).sort().map(([k,v])=>[k,v])),
    sec('Six-month trend',['Month','Income','Expenses','Savings'],months.map(m=>{const x=E.flows(M,m+'-01',E.monthEnd(m)); return [monthLabel(m),x.income,x.expense,E.totals(M,E.replay(M,E.monthEnd(m)<asOf?E.monthEnd(m):asOf)).assets];})),
    sec('Savings',['Measure','Amount'],[['Total savings',T.assets],['Bank and e-wallets',T.bank],['Cash on hand',T.cash],['Travel savings',travel],['Reserved for all goals',T.reserved]]),
    sec('Debt',['Measure','Amount'],[['Outstanding debt',T.debts],['Principal paid in range',inPeriodPrincipal],['Interest paid in range',f.interest],['Fees paid in range',f.fees],['Monthly obligations',vals(M.debts).reduce((n,d)=>n+E.debtInfo(d,s.debt[d.id],TODAY).monthly,0)]]),
    sec('Debt reduction progress',['Debt','Remaining','Cleared %'],vals(M.debts).map(d=>{const x=s.debt[d.id], base=Math.max(d.principal||0,(d.opening||0)+x.charged); return [d.name,x.out,base?(1-x.out/base)*100:0];}),{pct:2}),
    sec('Upcoming payments (30 days)',['Payment','Amount'],upcoming(30).map(u=>[u.due+' '+u.name,u.cents])),
    sec('Net worth',['Measure','Amount'],[...vals(M.accounts).map(x=>[nameOf('account',x.id),s.bal[x.id]||0]),['Total assets',T.assets],['Total liabilities',T.debts],['Net worth',T.netWorth]])
  ];
}

/* ---------- modal forms ---------- */
let toastTimer;
function toast(m) { const t = $('#toast'); t.textContent = m; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(()=>t.hidden=true, 4000); }
const closeModal = () => { $('#modal').innerHTML = ''; };
function sheet(html) { $('#modal').innerHTML = `<div class="overlay"><div class="sheet" role="dialog" aria-modal="true">${html}</div></div>`; }
/* field: {k,l,t,v,o,req,show(values),hint} ; submit returns an error string, or nothing on success */
function form({title, intro='', fields, ok='Save', onInput, submit}) {
  const opt = (o,v) => o.map(([a,b]) => `<option value="${esc(a)}" ${String(a)===String(v??'')?'selected':''}>${esc(b)}</option>`).join('');
  const html = fields.map(f => {
    const id = 'f_'+f.k, v = f.v ?? '';
    let c;
    if (f.t === 'select') c = `<select id="${id}">${opt(f.o, v)}</select>`;
    else if (f.t === 'check') return `<label class="check" data-w="${f.k}"><input type="checkbox" id="${id}" ${v?'checked':''}> ${esc(f.l)}</label>`;
    else if (f.t === 'textarea') c = `<textarea id="${id}" rows="2" maxlength="500">${esc(v)}</textarea>`;
    else if (f.t === 'money') c = `<input id="${id}" inputmode="decimal" placeholder="0.00" value="${v===''?'':E.plain(v)}">`;
    else if (f.t === 'file') c = `<input id="${id}" type="file" accept="image/*">`;
    else c = `<input id="${id}" type="${f.t==='date'?'date':f.t==='month'?'month':'text'}" ${f.t==='int'||f.t==='rate'?'inputmode="decimal"':'maxlength="80"'} value="${esc(v)}">`;
    return `<label data-w="${f.k}">${esc(f.l)}${f.req?' *':''}${c}${f.hint?`<span>${esc(f.hint)}</span>`:''}</label>`;
  }).join('');
  sheet(`<h2>${esc(title)}</h2>${intro?`<div class="muted">${intro}</div>`:''}<form id="frm" novalidate style="display:flex;flex-direction:column;gap:11px">${html}<div class="err" id="ferr" role="alert"></div><div class="row"><button class="primary" id="fok">${esc(ok)}</button>${btn('close','Cancel')}</div></form>`);
  const el = k => $('#f_'+k);
  const raw = () => Object.fromEntries(fields.map(f => [f.k, f.t==='check' ? el(f.k).checked : f.t==='file' ? el(f.k).files[0] : el(f.k).value.trim()]));
  const set = (k, v) => { const f = fields.find(x=>x.k===k); if (f.t==='check') el(k).checked = v; else el(k).value = f.t==='money' ? E.plain(v) : v; };
  const vis = () => { const r = raw(); for (const f of fields) if (f.show) $(`[data-w="${f.k}"]`).hidden = !f.show(r); };
  $('#frm').addEventListener('input', e => { vis(); if (onInput) { onInput(raw(), set, e.target.id.slice(2), el); vis(); } });
  $('#frm').addEventListener('submit', async e => {
    e.preventDefault();
    const r = raw(), out = {}, err = m => { $('#ferr').textContent = m; };
    for (const f of fields) {
      let v = r[f.k];
      if (f.show && !f.show(r)) { out[f.k] = f.t==='money'||f.t==='int'||f.t==='rate' ? 0 : f.t==='check' ? false : ''; continue; }
      if (f.req && (v === '' || v === false || v === undefined)) return err(f.t==='check' ? 'Please tick: '+f.l : f.l+' is required.');
      if (f.t==='money') { const c = v === '' ? 0 : E.parseMoney(v);
        if (c === null || (c < 0 && !f.signed)) return err(f.l+': enter an amount such as 1500 or 1500.50.');
        if (f.req && !c && !f.zero) return err(f.l+' must be more than zero.'); v = c; }
      if (f.t==='int' || f.t==='rate') { const n = v === '' ? 0 : Number(v);
        if (!Number.isFinite(n) || n < 0 || (f.t==='int' && !Number.isInteger(n)) || n > (f.max||100000)) return err(f.l+': enter a valid number'+(f.max?' up to '+f.max:'')+'.'); v = n; }
      out[f.k] = v;
    }
    if (!S.ready) return err('Your records are not loaded, so nothing can be saved yet.');
    $('#fok').disabled = true;
    try { const m = await submit(out); if (m) { $('#fok').disabled = false; return err(m); } closeModal(); toast(S.notice || 'Saved'); S.notice = ''; render(); }
    catch (x) { $('#fok').disabled = false; err('Could not save: ' + (x.message || x.code)); }
  });
  vis();
}
function confirmBox(title, text, yes, run) {
  sheet(`<h2>${esc(title)}</h2><p>${esc(text)}</p><div class="err" id="ferr" role="alert"></div><div class="row"><button class="primary" id="cy">${esc(yes)}</button>${btn('close','Cancel')}</div>`);
  $('#cy').onclick = async () => { $('#cy').disabled = true;
    try { const m = await run(); if (m) { $('#ferr').textContent = m; return; } closeModal(); render(); }
    catch (x) { $('#ferr').textContent = 'Could not finish: ' + (x.message || x.code); $('#cy').disabled = false; } };
}

/* ---------- writing records ---------- */
function problem(after) {
  const v = E.violations(M, {...M, ...after}, nameOf)[0];
  return v ? v[3] + fmt(v[2]) + '.' : '';
}
const describe = t => `${TYPES[t.type]} ${fmt(t.type==='adjust'?t.delta:t.cents)} on ${t.date}${t.from?' from '+nameOf('account',t.from):''}${t.to?' to '+nameOf('account',t.to):''}${t.type==='debtpay'?`, principal ${fmt(t.principal)}, interest ${fmt(t.interest)}, fees ${fmt(t.fees)}`:''}`;
function logAudit(action, what, ref, detail) {
  const at = new Date().toISOString(), id = uid();
  return put('audit-'+at.slice(0,7), id, {at, action, what, ref, detail}).catch(()=>toast('Saved, but the correction log could not be written.'));
}
async function saveTx(t, old) {
  const next = {...t, id: old ? old.id : t.id || uid(), ts: old ? old.ts : Date.now()};
  const bad = problem({tx:{...M.tx, [next.id]:next}});
  if (bad) return bad;
  const {id, s, ...body} = next;
  for (const k of Object.keys(body)) if (body[k] === '' || body[k] === undefined) delete body[k];
  await put(old ? old.s : shardFor(body.date), id, body);
  if (old) await logAudit('Edited', txText(old).title, id, 'Was: '+describe(old)+'. Now: '+describe(next)+'.');
  M = model(); ST = E.replay(M);
}
function deleteTx(t) {
  confirmBox('Delete this transaction?', describe(t)+'. Its effect on balances will be reversed.', 'Delete', async () => {
    const tx = {...M.tx}; delete tx[t.id];
    const bad = problem({tx}); if (bad) return bad;
    await put(t.s, t.id, null);
    if (t.receipt) await receiptRef(t.id).delete().catch(()=>{});
    await logAudit('Deleted', txText(t).title, t.id, describe(t));
    toast('Deleted and reversed');
  });
}

/* ---------- transaction forms ---------- */
const acctOpts = (filter = () => true, keep) => vals(M.accounts).filter(a => (!a.archived && filter(a)) || a.id === keep).map(a => [a.id, `${nameOf('account',a.id)} (${fmt(ST.bal[a.id]||0)})`]);
const F = {
  amount: v => ({k:'cents', l:'Amount (₱)', t:'money', req:true, v}),
  date: v => ({k:'date', l:'Date', t:'date', req:true, v: v || TODAY}),
  notes: v => ({k:'notes', l:'Notes', t:'textarea', v}),
  cat: (v, list = M.cats, l='Category') => ({k:'cat', l, t:'select', req:true, o: sortName(list).map(c=>[c.id,c.name]), v}),
};

function expenseForm(old, preset = {}) {
  const t = old || preset, credit = 'Credit (adds to a debt)';
  const fit = m => a => m==='Cash' ? a.kind==='cash' : m==='Bank Transfer'||m==='Debit Card' ? a.kind==='bank' : m==='E-wallet' ? a.kind==='ewallet' : true;
  const list = m => { const x = acctOpts(fit(m), t.from); return x.length ? x : [['','No matching account. Add one under Bank and cash']]; };
  const method = t.type==='charge' ? credit : t.method || 'Cash';
  const debts = vals(M.debts).map(d=>[d.id,d.name]);
  form({title: old ? 'Edit expense' : preset.title || 'Add expense', fields: [
    {k:'desc', l:'Expense name', t:'text', req:true, v:t.desc}, F.cat(t.cat), F.amount(t.cents), F.date(t.date),
    {k:'method', l:'Payment method', t:'select', o:[...METHODS, credit].map(m=>[m,m]), v:method},
    {k:'from', l:'Paid from', t:'select', o:list(method), v:t.from, req:true, show:r=>r.method!==credit},
    {k:'debtId', l:'Add to which debt', t:'select', o:debts.length?debts:[['','Add the card or SPayLater under Debts first']], v:t.debtId, req:true, show:r=>r.method===credit},
    {k:'goalId', l:'Spending from a savings goal or trip budget?', t:'select', o:[['','No'], ...sortName(M.goals).map(g=>[g.id,g.name])], v:t.goalId, show:r=>r.method!==credit},
    {k:'travelCat', l:'Trip budget item', t:'select', o:TRIP.map((n,i)=>[i,n]), v:t.travelCat, show:r=>r.goalId==='miami' && r.method!==credit},
    {k:'useFund', l:"Take it from the goal's saved money", t:'check', v:old?old.useFund:true, show:r=>!!r.goalId && r.method!==credit},
    F.notes(t.notes), {k:'file', l:t.receipt?'Replace receipt photo':'Receipt photo (optional)', t:'file'}],
    onInput: (r, set, k, el) => { if (k==='method' && r.method!==credit) el('from').innerHTML = list(r.method).map(([a,b])=>`<option value="${esc(a)}">${esc(b)}</option>`).join(''); },
    submit: async v => {
      const id = old ? old.id : preset.id || uid();
      if (!old && preset.id && M.tx[preset.id]) return 'This bill has already been marked as paid for that due date.';
      const isCredit = v.method === credit;
      const tx = {id, type:isCredit?'charge':'expense', desc:v.desc, cat:v.cat, cents:v.cents, date:v.date, method:isCredit?'Credit':v.method,
        from:isCredit?'':v.from, debtId:isCredit?v.debtId:'', goalId:v.goalId, travelCat:v.goalId==='miami'?v.travelCat:'', useFund:v.useFund, notes:v.notes, billId:t.billId, due:t.due, receipt:t.receipt||false};
      let data;
      if (v.file) { data = await shrink(v.file); if (!data) return 'That file could not be read as a photo.'; tx.receipt = true; }
      const month = v.date.slice(0,7), level = () => budgetRows(month).find(x=>x.cat===v.cat)?.level?.[0];
      const was = level(), bad = await saveTx(tx, old); if (bad) return bad;
      if (level() && level() !== was) S.notice = `Saved. ${catName(v.cat)}: ${level().toLowerCase()} for ${monthLabel(month)}.`;
      if (data) await receiptRef(id).set({data}).catch(()=>toast('Expense saved, but the receipt could not be stored.'));
    }});
}
async function shrink(file) {
  try { const img = await createImageBitmap(file);
    for (const [max,q] of [[1200,.7],[900,.6],[700,.5],[500,.4]]) {
      const k = Math.min(1, max/Math.max(img.width,img.height)), c = document.createElement('canvas');
      c.width = Math.round(img.width*k); c.height = Math.round(img.height*k);
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0,0,c.width,c.height); g.drawImage(img,0,0,c.width,c.height);
      const d = c.toDataURL('image/jpeg', q); if (d.length < 200000) return d;
    }
  } catch (e) {}
  return null;
}
function incomeForm(old, preset = {}) {
  const t = old || preset;
  form({title: old?'Edit income':'Add income', fields:[F.cat(t.cat, M.sources, 'Income source'), {k:'desc', l:'Income category or description', t:'text', v:t.desc}, F.amount(t.cents), F.date(t.date),
    {k:'to', l:'Receiving account', t:'select', o:acctOpts(undefined, t.to), v:t.to, req:true}, F.notes(t.notes)],
    submit: v => { if (!old && preset.id && M.tx[preset.id]) return 'That income is already recorded.';
      return saveTx({id:preset.id, type:'income', ...v, recurId:t.recurId}, old); }});
}
/* deposits, withdrawals and transfers. "out" = outside my accounts */
function moveForm(old, preset = {}) {
  const t = old || preset, out = ['out','Outside my accounts (not income or expense)'];
  form({title: old?'Edit '+TYPES[old.type].toLowerCase():preset.title||'Transfer money', intro:'Moving money between your own accounts never counts as income or expense.', fields:[
    {k:'from', l:'From', t:'select', o:[...acctOpts(undefined,t.from), out], v:t.from || (t.type==='deposit'?'out':'cash')},
    {k:'to', l:'To', t:'select', o:[...acctOpts(undefined,t.to), out], v:t.to || (t.type==='withdrawal'?'out':'')},
    F.amount(t.cents), F.date(t.date), F.notes(t.notes)],
    submit: v => { if (v.from===v.to) return 'Choose two different places.';
      const type = v.from==='out' ? 'deposit' : v.to==='out' ? 'withdrawal' : 'transfer';
      return saveTx({type, cents:v.cents, date:v.date, notes:v.notes, from:v.from==='out'?'':v.from, to:v.to==='out'?'':v.to}, old); }});
}
function adjustForm(acct, old) {
  const now = ST.bal[acct]||0;
  form({title:'Correct the balance of '+nameOf('account',acct), intro: old?'Edit the size of this adjustment (use a minus sign to reduce).':`The app shows ${fmt(now)}. Enter what you actually have. The difference is kept in history.`,
    fields: [old ? {k:'delta', l:'Adjustment (₱)', t:'money', signed:true, req:true, v:old.delta} : {k:'actual', l:'Actual balance (₱)', t:'money', req:true, zero:true, v:now}, F.date(old?.date), {k:'notes', l:'Reason', t:'text', req:true, v:old?.notes}],
    submit: v => { const delta = old ? v.delta : v.actual-now; if (!delta) return 'That matches the current balance already.';
      return saveTx({type:'adjust', to:acct, delta, cents:Math.abs(delta), date:v.date, notes:v.notes}, old); }});
}
function payForm(debtId, old) {
  const debts = vals(M.debts).filter(d => old || E.debtInfo(d, ST.debt[d.id], TODAY).paidOff === false);
  if (!debts.length) return toast('There is no unpaid debt to pay.');
  const first = M.debts[old?.debtId || debtId] || debts[0];
  const info = id => { const tx = {...M.tx}; if (old) delete tx[old.id];
    const st = E.replay({...M, tx}).debt[id], d = M.debts[id]; return {st, i:E.debtInfo(d, st, TODAY)}; };
  const split = (amount, fees, id) => { const {st,i} = info(id), net = Math.max(0, amount-fees);
    const interest = Math.min(net, i.interestDue); return {interest, principal: net-interest, completes: net >= i.due && i.due > 0}; };
  const d0 = info(first.id).i, amt = old ? old.cents : d0.due, s0 = old || split(amt, 0, first.id);
  let touched = !!old;
  form({title: old?'Edit debt payment':'Record debt payment', intro:'The split is suggested from your interest method. Change it to match your statement. Only interest and fees count as expense.', fields:[
    {k:'debtId', l:'Debt', t:'select', o:debts.map(d=>[d.id,d.name]), v:first.id},
    F.amount(amt), F.date(old?.date),
    {k:'from', l:'Payment source', t:'select', o:acctOpts(undefined, old?.from), v:old?.from || first.payAccount, req:true},
    {k:'principal', l:'Principal portion (₱)', t:'money', v:s0.principal}, {k:'interest', l:'Interest portion (₱)', t:'money', v:s0.interest},
    {k:'fees', l:'Additional fees (₱)', t:'money', v:old?.fees||0},
    {k:'completes', l:'This completes one installment (moves the next due date)', t:'check', v:s0.completes},
    F.notes(old?.notes)],
    onInput: (r, set, k) => { if (k==='completes') touched = true;
      if (k==='cents'||k==='fees'||k==='debtId') { const a = E.parseMoney(r.cents), f = E.parseMoney(r.fees||'0');
        if (a !== null && f !== null) { const s = split(a, f, r.debtId); set('principal', s.principal); set('interest', s.interest); if (!touched) set('completes', s.completes); } } },
    submit: v => { if (v.principal+v.interest+v.fees !== v.cents) return `Principal + interest + fees is ${fmt(v.principal+v.interest+v.fees)}, but the amount is ${fmt(v.cents)}. They must match.`;
      const d = M.debts[v.debtId];
      return saveTx({type:'debtpay', ...v, method: M.accounts[v.from].kind==='cash'?'Cash':M.accounts[v.from].kind==='ewallet'?'E-wallet':'Bank Transfer'}, old); }});
}
function debtTxForm(type, debtId, old) {
  const d = M.debts[old?.debtId || debtId];
  form({title: type==='interest' ? 'Interest charged on '+d.name : 'Add to the balance of '+d.name,
    intro: type==='interest' ? 'Enter the charge from your statement. It adds to what you owe and counts as expense when you pay it.' : 'Use this for new loan money received into an account. For purchases on credit, use Add expense instead.',
    fields: [F.amount(old?.cents), F.date(old?.date), ...(type==='borrow'?[{k:'to', l:'Money received into', t:'select', o:acctOpts(undefined, old?.to), v:old?.to, req:true}]:[]), F.notes(old?.notes)],
    submit: v => saveTx({type, debtId:d.id, ...v}, old)});
}
function saveForm(goalId, old) {
  const g = M.goals[old?.goalId || goalId];
  form({title:'Contribute to '+g.name, intro: g.hold ? 'The money moves into '+esc(nameOf('account',g.hold))+'. This is a transfer, not an expense.' : 'The money stays in the account you pick and is marked as reserved for this goal. This is not an expense.',
    fields: [F.amount(old ? old.cents : g.monthly || ''), F.date(old?.date), {k:'from', l:'Source account', t:'select', o:acctOpts(undefined, old?.from), v:old?.from, req:true}, F.notes(old?.notes)],
    submit: async v => saveTx({type:'save', goalId:g.id, ...v, to: g.hold && g.hold !== v.from ? g.hold : ''}, old)});
}
function unsaveForm(goalId, old) {
  const g = M.goals[old?.goalId || goalId];
  const held = vals(M.accounts).filter(a => (ST.res[a.id]||{})[g.id] > 0 || a.id === old?.from).map(a=>[a.id, `${nameOf('account',a.id)} (${fmt((ST.res[a.id]||{})[g.id]||0)} held)`]);
  if (!held.length) return toast('This goal has no money to withdraw yet.');
  form({title:'Withdraw from '+g.name, intro: g.protected?'This fund is protected. Give a reason and confirm.':'', ok:'Withdraw', fields:[
    F.amount(old?.cents), F.date(old?.date), {k:'from', l:'Take from', t:'select', o:held, v:old?.from},
    {k:'to', l:'Destination account', t:'select', o:acctOpts(undefined, old?.to), v:old?.to || old?.from || held[0][0], hint:'Picking the same account only removes the reservation.'},
    {k:'purpose', l:'Purpose', t:'text', req:true, v:old?.purpose}, F.notes(old?.notes),
    ...(g.protected?[{k:'sure', l:'Yes, I want to take money out of this protected fund', t:'check', req:true}]:[])],
    submit: v => { delete v.sure; return saveTx({type:'unsave', goalId:g.id, ...v, to: v.to===v.from ? '' : v.to}, old); }});
}
function editTx(t) {
  if (t.type==='expense'||t.type==='charge') return expenseForm(t);
  if (t.type==='income') return incomeForm(t);
  if (['transfer','deposit','withdrawal'].includes(t.type)) return moveForm(t);
  if (t.type==='adjust') return adjustForm(t.to, t);
  if (t.type==='debtpay') return payForm(t.debtId, t);
  if (t.type==='borrow'||t.type==='interest') return debtTxForm(t.type, t.debtId, t);
  if (t.type==='save') return saveForm(t.goalId, t);
  return unsaveForm(t.goalId, t);
}

/* ---------- accounts, debts, bills, goals ---------- */
async function saveItem(doc, kind, obj, old) {
  const bad = problem({[kind]:{...M[kind], [obj.id]:obj}}); if (bad) return bad;
  await put(doc, obj.id, obj);
  if (old) await logAudit('Edited', obj.name, obj.id, kind.replace(/s$/,'')+' details changed'+(old.initial!==obj.initial?`; initial balance ${fmt(old.initial||0)} to ${fmt(obj.initial||0)}`:'')+(old.opening!==obj.opening?`; starting principal ${fmt(old.opening||0)} to ${fmt(obj.opening||0)}`:''));
}
function removeItem(doc, kind, id, label, blocked) {
  if (blocked) return toast(blocked);
  confirmBox('Delete '+label+'?', 'This cannot be undone.', 'Delete', async () => { await put(doc, id, null); await logAudit('Deleted', label, id, kind); });
}
function accountForm(id) {
  const a = M.accounts[id], cash = a?.kind === 'cash';
  form({title: a?'Edit '+a.name:'Add account', fields:[
    ...(cash?[]:[{k:'bank', l:'Bank or e-wallet name', t:'text', req:true, v:a?.bank}, {k:'name', l:'Account name', t:'text', req:true, v:a?.name},
      {k:'type', l:'Account type', t:'select', o:['Savings','Checking','Payroll','Time deposit','E-wallet'].map(x=>[x,x]), v:a?.type},
      {k:'last4', l:'Last 4 digits of account number (optional)', t:'text', v:a?.last4, hint:'Never enter the full number.'}]),
    {k:'initial', l:cash?'Initial cash balance (₱)':'Initial balance (₱)', t:'money', v:a?.initial ?? ''}, {k:'created', l:'Balance as of', t:'date', req:true, v:a?.created||TODAY}, F.notes(a?.notes),
    ...(a&&!cash?[{k:'archived', l:'Archive (hide from pickers; balance must be zero)', t:'check', v:a.archived}]:[])],
    submit: v => { if (v.last4 && !/^\d{1,4}$/.test(v.last4)) return 'Enter only the last 4 digits.';
      if (v.archived && ST.bal[id]) return 'Move the remaining money out before archiving.';
      const obj = {...a, ...v, id: a?.id || uid(), kind: cash?'cash':v.type==='E-wallet'?'ewallet':'bank', name: cash?'Cash on Hand':v.name};
      return saveItem('accounts', 'accounts', obj, a); }});
}
function debtForm(id) {
  const d = M.debts[id], st = d && ST.debt[id], done = st?.done || 0, i = d && E.debtInfo(d, st, TODAY);
  const curNext = d ? E.occ(d.nextDue, d.freq, done, d.anchor) || d.nextDue : '', curRem = d?.openingRemaining ? Math.max(0, d.openingRemaining-done) : '';
  form({title: d?'Edit '+d.name:'Add debt or loan', fields:[
    {k:'name', l:'Debt name', t:'text', req:true, v:d?.name}, {k:'creditor', l:'Creditor or lender', t:'text', req:true, v:d?.creditor},
    {k:'cat', l:'Debt category', t:'select', o:DEBTCATS.map(x=>[x,x]), v:d?.cat},
    {k:'originalLoan', l:'Original loan amount (₱)', t:'money', req:true, v:d?.originalLoan, zero:true},
    {k:'principal', l:'Original principal (₱)', t:'money', v:d?.principal, hint:'Leave blank if the same as the loan amount.'},
    {k:'opening', l:d?'Principal owed when you added it (₱)':'Principal still owed today (₱)', t:'money', req:true, zero:true, v:d?.opening},
    ...(d?[]:[{k:'proceeds', l:'Is this new money you are receiving now?', t:'select', o:[['','No, the debt already exists'], ...acctOpts().map(([a,b])=>[a,'Yes, add it to '+b])]}]),
    {k:'method', l:'Interest calculation method', t:'select', o:[['flat','Flat rate (on original principal)'],['diminishing','Diminishing balance'],['fixed','Fixed interest amount'],['manual','Manually entered charges']], v:d?.method},
    {k:'rate', l:'Interest rate (%)', t:'rate', max:1000, v:d?.rate, show:r=>r.method==='flat'||r.method==='diminishing'},
    {k:'ratePer', l:'Rate is per', t:'select', o:[['month','Month'],['year','Year']], v:d?.ratePer, show:r=>r.method==='flat'||r.method==='diminishing'},
    {k:'fixedInterest', l:'Fixed interest per payment (₱)', t:'money', v:d?.fixedInterest, show:r=>r.method==='fixed'},
    {k:'installment', l:'Installment per payment (₱)', t:'money', v:d?.installment, hint:'Use the figure on your statement. Blank lets the app compute it.'},
    {k:'freq', l:'Payment frequency', t:'select', o:['monthly','semimonthly','biweekly','weekly','quarterly','annual'].map(k=>[k,FREQ[k]]), v:d?.freq},
    {k:'start', l:'Loan start date', t:'date', v:d?.start}, {k:'firstDue', l:'First payment date', t:'date', v:d?.firstDue},
    {k:'nextDue', l:'Next unpaid due date', t:'date', req:true, v:curNext},
    {k:'anchor', l:'Monthly due day (1 to 31)', t:'int', max:31, v:d?.anchor||'', show:r=>['monthly','quarterly','annual','semimonthly'].includes(r.freq), hint:'Blank uses the day of the next due date.'},
    {k:'maturity', l:'Maturity date', t:'date', v:d?.maturity},
    {k:'count', l:'Total number of installments', t:'int', v:d?.count||''}, {k:'openingRemaining', l:'Installments still to pay', t:'int', v:curRem},
    {k:'payMethod', l:'Payment method', t:'select', o:METHODS.map(x=>[x,x]), v:d?.payMethod}, {k:'payAccount', l:'Usual payment account', t:'select', o:acctOpts(), v:d?.payAccount}, F.notes(d?.notes)],
    submit: async v => {
      if (!v.principal) v.principal = v.originalLoan || v.opening;
      const proceeds = v.proceeds; delete v.proceeds;
      const obj = {...d, ...v, id:d?.id||uid(), created:d?.created||TODAY};
      if (d && v.nextDue === curNext && (v.anchor||0) === (d.anchor||0) && v.freq === d.freq) obj.nextDue = d.nextDue;
      else { obj.anchor = v.anchor || +v.nextDue.slice(8); obj.nextDue = done ? E.occ(v.nextDue, v.freq, -done, obj.anchor) : v.nextDue; }
      if (v.openingRemaining) obj.openingRemaining = v.openingRemaining + done;
      if (proceeds) { const amt = obj.opening; obj.opening = 0; obj.openingRemaining = obj.openingRemaining || obj.count; if (!obj.installment) obj.installment = E.installmentFor({...obj, opening:amt});
        await put('debts', obj.id, obj); M = model(); ST = E.replay(M);
        return saveTx({type:'borrow', debtId:obj.id, to:proceeds, cents:amt, date:v.start||TODAY}); }
      /* keep a computed installment stable as the balance falls */
      if (!obj.installment) obj.installment = E.installmentFor(obj);
      return saveItem('debts', 'debts', obj, d); }});
}
function billForm(id) {
  const b = M.bills[id], next = b && (E.billDue(b, M.tx, E.addMonths(TODAY,24))[0] || b.first);
  form({title: b?'Edit bill':'Add bill', fields:[
    {k:'name', l:'Bill name', t:'text', req:true, v:b?.name}, {k:'cat', l:'Bill category', t:'select', o:BILLCATS.map(x=>[x,x]), v:b?.cat},
    {k:'expCat', l:'Count it as which expense category', t:'select', o:sortName(M.cats).map(c=>[c.id,c.name]), v:b?.expCat||'c2'},
    {k:'cents', l:'Amount (₱)', t:'money', req:true, v:b?.cents}, {k:'first', l:b?'Next due date':'First due date', t:'date', req:true, v:next},
    {k:'freq', l:'Payment frequency', t:'select', o:['monthly','semimonthly','biweekly','weekly','quarterly','annual','once'].map(k=>[k,FREQ[k]]), v:b?.freq},
    {k:'method', l:'Payment method', t:'select', o:METHODS.map(x=>[x,x]), v:b?.method}, {k:'account', l:'Payment account', t:'select', o:acctOpts(), v:b?.account},
    {k:'active', l:'Active (keep generating due dates)', t:'check', v:b?b.active:true}],
    submit: v => { if (b && v.first === next) v.first = b.first; return put('bills', b?.id||uid(), {...b, ...v, id:b?.id||uid()}); }});
}
function recurForm(id) {
  const r = M.recur[id];
  form({title: r?'Edit recurring income':'Add recurring income', intro:'On each date the app asks you to confirm that it arrived, then adds it to the account.', fields:[
    {k:'name', l:'Name', t:'text', req:true, v:r?.name}, {k:'cat', l:'Income source', t:'select', o:sortName(M.sources).map(c=>[c.id,c.name]), v:r?.cat},
    {k:'cents', l:'Amount (₱)', t:'money', req:true, v:r?.cents}, {k:'to', l:'Receiving account', t:'select', o:acctOpts(), v:r?.to},
    {k:'freq', l:'How often', t:'select', o:['monthly','semimonthly','biweekly','weekly'].map(k=>[k,FREQ[k]]), v:r?.freq}, {k:'first', l:'Next pay date', t:'date', req:true, v:r?.first||TODAY}],
    submit: v => { const nid = r?.id||uid(); return put('recur', nid, {...r, ...v, id:nid}); }});
}
function goalForm(id) {
  const g = M.goals[id];
  form({title: g?'Edit '+g.name:'Add savings goal', fields:[
    {k:'name', l:'Goal name', t:'text', req:true, v:g?.name}, {k:'target', l:'Target amount (₱)', t:'money', req:true, v:g?.target},
    {k:'monthly', l:'Monthly contribution target (₱)', t:'money', v:g?.monthly}, {k:'date', l:g?.miami?'Target travel date':'Target date', t:'date', v:g?.date, req:!!g?.miami},
    {k:'start', l:'First month you plan to contribute', t:'month', v:g?.start||TODAY.slice(0,7)},
    {k:'hold', l:'Where is the money kept?', t:'select', o:[['','Stays in the source account, marked as reserved'], ...acctOpts(undefined,g?.hold).map(([a,b])=>[a,'Move it to '+b])], v:g?.hold},
    {k:'protected', l:'Protected: ask for a reason and confirmation before withdrawals', t:'check', v:g?.protected}],
    submit: v => { if (g && v.hold !== g.hold && E.goalReserved(ST, g.id)) return 'Withdraw the current money first, then change where it is kept.';
      const nid = g?.id||uid(); return put('goals', nid, {alloc:{}, ...g, ...v, id:nid}); }});
}
function budgetForm() {
  const m = budgetMonth || TODAY.slice(0,7), cur = budgetFor(m).limits, cats = sortName(M.cats);
  form({title:'Limits for '+monthLabel(m), intro:'Leave a category blank for no limit.', fields: cats.map(c=>({k:c.id, l:c.name+' (₱)', t:'money', v:cur[c.id]||''})),
    submit: v => { const limits = {}; for (const c of cats) limits[c.id] = v[c.id]||0; return put('budgets', m, {limits}); }});
}
function catForm(arg) {
  const [doc,id] = arg.split('|'), c = M[doc==='cats'?'cats':'sources'][id];
  form({title: c?'Rename':'Add', fields:[{k:'name', l:'Name', t:'text', req:true, v:c?.name}], submit: v => { const nid = c?.id || uid(); return put(doc, nid, {id:nid, name:v.name, order:c?.order??50}); }});
}

/* ---------- exports ---------- */
let downloads = null;
if (window.host) host.use('downloads').then(d => downloads = d);
async function saveFile(filename, data) {
  if (!downloads) return toast('Downloads are not ready yet. Try again in a moment.');
  try { await downloads.save({filename, data}); return true; }
  catch (e) { toast(e.code === 'declined' ? 'Download cancelled.' : 'Could not download ('+e.code+').'); }
}
const csvCell = v => { let s = String(v ?? ''); if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? '"'+s.replace(/"/g,'""')+'"' : s; };
const money = c => ({m:c});
function txRows() {
  const [a,b] = range();
  return [['Transaction ID','Type','Description','Amount (PHP)','Date','Source account','Destination account','Category','Principal','Interest','Fees','Method','Notes'],
    ...vals(M.tx).filter(t=>t.date>=a&&t.date<=b).sort(E.byDate).map(t => [t.id, TYPES[t.type], txText(t).title, money(t.type==='adjust'?t.delta:t.cents), t.date, t.from?nameOf('account',t.from):'', t.to?nameOf('account',t.to):'', t.cat?catName(t.cat):'',
      t.type==='debtpay'?money(t.principal):'', t.type==='debtpay'?money(t.interest):'', t.type==='debtpay'?money(t.fees):'', t.method||'', [t.purpose,t.notes].filter(Boolean).join(' · ')])];
}
const toCsv = rows => '\ufeff' + rows.map(r => r.map(c => c && c.m !== undefined ? E.plain(c.m) : csvCell(c)).join(',')).join('\r\n');
function zip(files) {
  const enc = new TextEncoder(), table = Array.from({length:256}, (_,n) => { for (let k=0;k<8;k++) n = n&1 ? 0xedb88320^(n>>>1) : n>>>1; return n>>>0; });
  const crc = d => { let c = ~0; for (const b of d) c = table[(c^b)&255]^(c>>>8); return (~c)>>>0; };
  const head = (n, pairs) => { const b = new DataView(new ArrayBuffer(n)); let o = 0; for (const [size,v] of pairs) { size===4 ? b.setUint32(o,v,true) : b.setUint16(o,v,true); o+=size; } return new Uint8Array(b.buffer); };
  const parts = [], central = []; let off = 0;
  for (const [name, text] of files) {
    const n = enc.encode(name), d = enc.encode(text), c = crc(d);
    const common = [[2,20],[2,0x800],[2,0],[2,0],[2,33],[4,c],[4,d.length],[4,d.length],[2,n.length],[2,0]];
    parts.push(head(30, [[4,0x04034b50], ...common]), n, d);
    central.push(head(46, [[4,0x02014b50],[2,20], ...common, [2,0],[2,0],[2,0],[4,0],[4,off]]), n);
    off += 30 + n.length + d.length;
  }
  const size = central.reduce((s,x)=>s+x.length,0);
  return new Blob([...parts, ...central, head(22, [[4,0x06054b50],[2,0],[2,0],[2,files.length],[2,files.length],[4,size],[4,off],[2,0]])]);
}
const xml = s => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
function toXlsx(sheets) {
  const names = [], used = new Set();
  for (const [n] of sheets) { let s = n.replace(/[\[\]:*?\/\\]/g,'').slice(0,31), i = 2; while (used.has(s.toLowerCase())) s = s.slice(0,28)+' '+i++; used.add(s.toLowerCase()); names.push(s); }
  const colName = i => i < 26 ? String.fromCharCode(65+i) : 'A'+String.fromCharCode(39+i);
  const cell = (v, ref, bold) => v && v.m !== undefined ? `<c r="${ref}" s="1"><v>${E.plain(v.m)}</v></c>` : typeof v === 'number' ? `<c r="${ref}" s="3"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"${bold?' s="2"':''}><is><t xml:space="preserve">${xml(v??'')}</t></is></c>`;
  const ws = rows => `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="20" width="22" customWidth="1"/></cols><sheetData>${rows.map((r,i)=>`<row r="${i+1}">${r.map((v,j)=>cell(v, colName(j)+(i+1), i===0)).join('')}</row>`).join('')}</sheetData></worksheet>`;
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', P = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
  return zip([
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${P}sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${P}styles+xml"/>${names.map((_,i)=>`<Override PartName="/xl/worksheets/sheet${i+1}.xml" ContentType="${P}worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${R}"><sheets>${names.map((n,i)=>`<sheet name="${xml(n)}" sheetId="${i+1}" r:id="rId${i+1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((_,i)=>`<Relationship Id="rId${i+1}" Type="${R}/worksheet" Target="worksheets/sheet${i+1}.xml"/>`).join('')}<Relationship Id="rId${names.length+1}" Type="${R}/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="&quot;₱&quot;#,##0.00;-&quot;₱&quot;#,##0.00"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="4"><xf/><xf numFmtId="164" applyNumberFormat="1"/><xf fontId="1" applyFont="1"/><xf numFmtId="2" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`],
    ...sheets.map(([,rows],i) => [`xl/worksheets/sheet${i+1}.xml`, ws(rows)])]);
}
const reportSheets = () => report().map(s => [s.title, [s.head, ...s.rows.map(r => r.map((c,i) => i>0 && typeof c==='number' ? (s.pct===i ? Math.round(c*10)/10 : money(c)) : c))]]);
function toPdf(title, sections) {
  const safe = s => String(s).replace(/₱/g,'PHP ').replace(/−/g,'-').replace(/[–—]/g,'-').replace(/→/g,'>').replace(/[^\x20-\xff]/g,'?').replace(/[\\()]/g,'\\$&');
  const pages = []; let ops, y;
  const text = (x, s, size=9, bold) => ops.push(`BT /F${bold?2:1} ${size} Tf ${x} ${y} Td (${safe(s)}) Tj ET`);
  const newPage = () => { ops = []; pages.push(ops); y = 800; };
  newPage(); text(40, title, 15, true); y -= 24;
  for (const s of sections) {
    const n = s.head.length, first = n > 2 ? 160 : 340, w = (515-first)/(n-1);
    const line = (r, bold) => { if (y < 50) newPage(); r.forEach((c,i) => text(i ? Math.round(40+first+w*(i-1)) : 40, String(c).slice(0, i?24:n>2?30:66), 9, bold)); y -= 13; };
    if (y < 100) newPage(); text(40, s.title, 11, true); y -= 16; line(s.head, true);
    if (!s.rows.length) line(['No data']); else s.rows.forEach(r => line(r.map((c,i) => i>0 && typeof c==='number' ? (s.pct===i ? c.toFixed(1)+'%' : (c<0?'-':'')+'PHP '+fmt(Math.abs(c)).slice(1)) : c)));
    y -= 10;
  }
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${pages.map((_,i)=>`${5+i*2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'];
  pages.forEach((p,i) => { const body = p.join('\n'); objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6+i*2} 0 R >>`, `<< /Length ${body.length} >>\nstream\n${body}\nendstream`); });
  let out = '%PDF-1.4\n'; const off = [];
  objs.forEach((o,i) => { off.push(out.length); out += `${i+1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length+1}\n0000000000 65535 f \n${off.map(o=>String(o).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size ${objs.length+1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF`;
  return Uint8Array.from(out, c => c.charCodeAt(0) & 255);
}
function toIcs() {
  const text = s => String(s).replace(/([\\;,])/g,'\\$1').replace(/\n/g,'\\n'), stamp = new Date().toISOString().replace(/[-:]/g,'').slice(0,15)+'Z';
  const events = [];
  const items = upcoming(90);
  for (const b of vals(M.bills)) for (const due of E.billDue(b, M.tx, E.addDays(TODAY,90))) if (!items.some(u=>u.id===b.id&&u.due===due)) items.push({id:b.id,name:b.name,due,cents:b.cents});
  for (const d of vals(M.debts)) { const i = E.debtInfo(d, ST.debt[d.id], TODAY); if (i.paidOff) continue;
    for (let k = 1; k < 26 && (i.remaining === null || k < i.remaining); k++) { const due = E.occ(d.nextDue, d.freq, ST.debt[d.id].done+k, d.anchor); if (due > E.addDays(TODAY,90)) break; items.push({id:d.id, name:d.name, due, cents:i.installment}); } }
  for (const u of items) for (const n of [7,3,1,0]) {
    const day = E.addDays(u.due, -n); if (day < TODAY) continue;
    const label = `${n===0?'Due today':'Due in '+n+' day'+(n>1?'s':'')}: ${u.name} PHP ${E.plain(u.cents)}`;
    events.push(['BEGIN:VEVENT', `UID:${u.id}-${u.due}-${n}@pesoledger`, 'DTSTAMP:'+stamp, `DTSTART:${day.replace(/-/g,'')}T090000`, 'DURATION:PT15M', 'SUMMARY:'+text(label), 'BEGIN:VALARM','ACTION:DISPLAY','DESCRIPTION:'+text(label),'TRIGGER:PT0S','END:VALARM','END:VEVENT']);
  }
  return events.length ? ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Peso ledger//EN', ...events.flat(), 'END:VCALENDAR'].join('\r\n') : '';
}

/* ---------- backup and restore ---------- */
const DOCNAME = /^(accounts|debts|bills|recur|goals|cats|sources|budgets|settings|t-\d{4}-\d{2}(-\d+)?|audit-\d{4}-\d{2})$/;
async function backup() {
  const receipts = {};
  for (const t of vals(M.tx)) if (t.receipt) { const s = await receiptRef(t.id).get(); if (s.exists) receipts[t.id] = s.data().data; }
  if (await saveFile(`peso-ledger-backup-${TODAY}.json`, JSON.stringify({app:'peso-ledger', version:1, date:TODAY, docs:S.docs, receipts}))) await put('settings', 'lastBackup', {date:TODAY});
}
async function restore(file) {
  let b;
  try { b = JSON.parse(await file.text()); } catch (e) { return toast('That file is not a readable backup.'); }
  const obj = x => x && typeof x === 'object' && !Array.isArray(x);
  if (b.app !== 'peso-ledger' || !obj(b.docs) || !Object.entries(b.docs).every(([k,v]) => DOCNAME.test(k) && obj(v))) return toast('That file is not a Peso ledger backup.');
  const cents = x => x === undefined || x === null || Number.isSafeInteger(x);
  for (const [k,v] of Object.entries(b.docs)) if (k.startsWith('t-')) for (const t of Object.values(v))
    if (t && !(TYPES[t.type] && /^\d{4}-\d{2}-\d{2}$/.test(t.date) && [t.cents,t.delta,t.principal,t.interest,t.fees].every(cents))) return toast('The backup has a damaged record, so nothing was changed.');
  confirmBox('Replace everything with this backup?', `The backup is from ${dateLabel(b.date)}. Records you have now will be replaced by it.`, 'Restore', async () => {
    if (!S.ready) return 'Records are not loaded yet.';
    for (const [k,v] of Object.entries(b.docs)) await putDoc(k, v);
    for (const k of Object.keys(S.docs)) if (!b.docs[k]) await dropDoc(k);
    for (const [id,data] of Object.entries(b.receipts||{})) if (/^[\w.~-]+$/.test(id) && /^data:image\/jpeg;base64,/.test(data)) await receiptRef(id).set({data});
    toast('Backup restored');
  });
}

/* ---------- rendering and actions ---------- */
let ourTheme = false;
function applyTheme() {
  const t = M.settings.theme?.value;
  if (t === 'light' || t === 'dark') { document.documentElement.dataset.theme = t; ourTheme = true; }
  else if (ourTheme) { delete document.documentElement.dataset.theme; ourTheme = false; }
}
function render() {
  TODAY = today(); M = model(); ST = E.replay(M); applyTheme();
  const active = document.activeElement, keep = active && active.closest('#view') && active.id, pos = keep && active.selectionStart;
  $('nav').innerHTML = '<b>Peso ledger</b>' + PAGES.map(([k,l]) => `<a href="#${k}" class="${k===page?'on':''}">${l}</a>`).join('');
  $('nav').classList.toggle('open', menu);
  for (const b of document.querySelectorAll('.tabbar button')) b.classList.toggle('on', b.dataset.arg === page);
  const banner = S.error ? `<div class="banner" role="alert">${esc(S.error)}</div>` : !S.ready ? '<div class="banner">Loading your records…</div>' : '';
  $('#view').innerHTML = `<div class="head"><h1>${PAGES.find(p=>p[0]===page)[1]}</h1>${btn('quick','＋ Add','primary')}</div>${banner}${S.ready ? VIEW[page]() : ''}`;
  if (keep) { const el = document.getElementById(keep); if (el) { el.focus(); try { el.setSelectionRange(pos,pos); } catch (e) {} } }
}
function go(p) { page = PAGES.some(x=>x[0]===p) ? p : 'home'; menu = false; try { if (location.hash !== '#'+page) location.hash = page; } catch (e) {} render(); window.scrollTo(0,0); }
const setTheme = v => put('settings','theme',{value:v||'device'}).then(render);
const ACT = {
  close: closeModal, go,
  menu: () => { menu = !menu; render(); },
  more: () => { txf.n += 60; render(); },
  quick: () => sheet(`<h2>Add a record</h2>${[['expense','Expense'],['income','Income'],['transfer','Transfer, deposit or withdrawal'],['pay','Debt payment'],['save:miami','Miami fund contribution'],['adddebt','New debt or loan'],['editbill','New bill']].map(([a,l])=>{const [x,y]=a.split(':'); return btn(x,l,'',y||'');}).join('')}${btn('close','Cancel')}`),
  expense: () => expenseForm(), income: () => incomeForm(),
  tripexp: () => expenseForm(null, {title:'Record travel expense', goalId:'miami', cat:'c8'}),
  spendgoal: id => expenseForm(null, {title:'Spend from '+M.goals[id].name, goalId:id}),
  transfer: id => moveForm(null, {from:id}),
  deposit: id => moveForm(null, {title:'Deposit or receive money', type:'deposit', to:id, from:id==='cash'?'out':'cash'}),
  withdraw: id => moveForm(null, {title:'Withdraw money', type:'withdrawal', from:id, to:id==='cash'?(vals(M.accounts).find(a=>a.kind==='bank')?.id||'out'):'cash'}),
  adjust: id => adjustForm(id),
  addacct: () => accountForm(), editacct: accountForm,
  delacct: id => removeItem('accounts','account',id,nameOf('account',id), vals(M.recur).some(r=>r.to===id) || vals(M.goals).some(g=>g.hold===id) ? 'A goal or recurring income still uses this account.' : ''),
  history: id => { txf = {...txf, acct:id, type:'', cat:'', q:''}; go('tx'); },
  edittx: id => editTx(M.tx[id]), deltx: id => deleteTx(M.tx[id]),
  receipt: async id => { sheet('<p>Loading receipt…</p>'); const s = await receiptRef(id).get().catch(()=>null);
    const d = s?.exists && s.data().data; sheet((d && d.startsWith('data:image/jpeg') ? `<img alt="Receipt" src="${esc(d)}">` : '<p>The receipt could not be loaded.</p>') + btn('close','Close')); },
  adddebt: () => debtForm(), editdebt: debtForm, pay: id => payForm(id), borrow: id => debtTxForm('borrow', id), charge_i: id => debtTxForm('interest', id),
  dhistory: id => sheet(`<h2>${esc(M.debts[id].name)} history</h2>${sortedTx().some(t=>t.debtId===id&&t.type==='debtpay') ? debtHistory(sortedTx().filter(t=>t.debtId===id&&t.type==='debtpay')) : empty('No payments recorded yet.')}${txList(sortedTx().filter(t=>t.debtId===id))}${btn('close','Close')}`),
  deldebt: id => removeItem('debts','debt',id,M.debts[id].name, vals(M.tx).some(t=>t.debtId===id) ? 'This debt has records. Delete them under History first.' : ''),
  editbill: billForm, delbill: id => removeItem('bills','bill',id,M.bills[id].name),
  paybill: arg => { const [id,due] = arg.split('|'), b = M.bills[id];
    expenseForm(null, {title:`Pay ${b.name}, due ${dateLabel(due)}`, id:'bill~'+id+'~'+due, billId:id, due, desc:b.name, cat:b.expCat, cents:b.cents, method:b.method, from:b.account}); },
  skipbill: arg => { const [id,due] = arg.split('|'); confirmBox('Skip this due date?', `${M.bills[id].name} due ${dateLabel(due)} will be dropped without recording a payment.`, 'Skip', () => put('bills', id, {...M.bills[id], skipped:{...M.bills[id].skipped, [due]:true}})); },
  editrec: recurForm, delrec: id => removeItem('recur','recurring income',id,M.recur[id].name),
  recv: arg => { const [id,due] = arg.split('|'), r = M.recur[id]; incomeForm(null, {id:'rec~'+id+'~'+due, recurId:id, desc:r.name, cat:r.cat, cents:r.cents, to:r.to, date:due}); },
  skipinc: arg => { const [id,due] = arg.split('|'); confirmBox('Skip this pay date?', `${M.recur[id].name} on ${dateLabel(due)} will not be recorded.`, 'Skip', () => put('recur', id, {...M.recur[id], skipped:{...M.recur[id].skipped, [due]:true}})); },
  save: id => saveForm(id), unsave: id => unsaveForm(id), editgoal: goalForm,
  ghistory: id => sheet(`<h2>${esc(M.goals[id].name)} history</h2>${txList(sortedTx().filter(t=>t.goalId===id))}${btn('close','Close')}`),
  delgoal: id => removeItem('goals','goal',id,M.goals[id].name, vals(M.tx).some(t=>t.goalId===id) ? 'This goal has records. Delete them under History first.' : ''),
  alloc: k => { const g = M.goals.miami; form({title:TRIP[k]+' budget', fields:[{k:'v', l:'Budgeted amount (₱)', t:'money', v:(g.alloc||{})[k]||''}], submit: v => put('goals','miami',{...g, alloc:{...g.alloc, [k]:v.v}})}); },
  budget: budgetForm, editcat: catForm,
  delcat: arg => { const [doc,id] = arg.split('|'), c = M[doc][id];
    const used = vals(M.tx).some(t=>t.cat===id) || vals(M.recur).some(r=>r.cat===id) || vals(M.bills).some(b=>b.expCat===id);
    removeItem(doc, 'category', id, c.name, used ? 'This is in use by existing records. Rename it, or reassign those records first.' : ''); },
  ics: () => { const f = toIcs(); f ? saveFile('payment-reminders.ics', f) : toast('No upcoming payments in the next 90 days.'); },
  exp_csv: () => saveFile(`transactions-${range()[0]}-to-${range()[1]}.csv`, toCsv(txRows())),
  exp_xlsx: () => saveFile(`finance-report-${range()[0]}-to-${range()[1]}.xlsx`, toXlsx([...reportSheets(), ['Transactions', txRows()]])),
  exp_pdf: () => saveFile(`finance-report-${range()[0]}-to-${range()[1]}.pdf`, toPdf(`Financial report ${range()[0]} to ${range()[1]}`, report())),
  backup: () => backup().catch(e => toast('Backup failed: '+(e.message||e.code))),
  restore: () => $('#restorefile').click(),
  theme: setTheme,
  wipe: () => form({title:'Erase all data', intro:'This removes every record permanently. Type ERASE to confirm.', ok:'Erase everything', fields:[{k:'word', l:'Type ERASE', t:'text', req:true}],
    submit: async v => { if (v.word !== 'ERASE') return 'Type ERASE in capital letters.';
      for (const t of vals(M.tx)) if (t.receipt) await receiptRef(t.id).delete();
      for (const k of Object.keys(S.docs)) await dropDoc(k); }})
};
document.addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (b) { if (b.closest('#modal') && b.dataset.act !== 'close') closeModal();
    if (!S.ready && !['close','menu','go'].includes(b.dataset.act)) return toast('Your records are not loaded yet.');
    Promise.resolve(ACT[b.dataset.act](b.dataset.arg)).catch(x => toast('That did not work: '+(x.message||x.code))); return; }
  if (menu && !e.target.closest('nav')) { menu = false; render(); }
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });
document.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'pk') { period.kind = t.value; if (t.value==='custom' && !period.from) { period.from = TODAY.slice(0,7)+'-01'; period.to = TODAY; } render(); }
  else if (t.id === 'pfrom' || t.id === 'pto') { period[t.id.slice(1)] = t.value; render(); }
  else if (t.id === 'bm') { budgetMonth = t.value; render(); }
  else if (t.dataset.f) { txf[t.dataset.f] = t.value; render(); }
  else if (t.id === 'restorefile' && t.files[0]) restore(t.files[0]);
});
document.addEventListener('input', e => { if (e.target.id === 'q') { txf.q = e.target.value; render(); } });
window.addEventListener('hashchange', () => { const h = location.hash.slice(1) || 'home'; if (h !== page && PAGES.some(x=>x[0]===h)) go(h); });
page = PAGES.some(x=>x[0]===location.hash.slice(1)) ? location.hash.slice(1) : 'home';
render();
connect(render);

/* additions for the installed app */
const baseSettings = VIEW.settings;
VIEW.settings = () => card('Account', `<p>Signed in as ${esc(window.signedInAs || '')}</p>${btn('signout','Sign out')}`) + baseSettings();
ACT.signout = () => window.signOutApp();
const baseRender = render;
render = function () {
  baseRender();
  if (!navigator.onLine) $('#view').insertAdjacentHTML('afterbegin', '<div class="banner">You are offline. Changes are kept on this device and sync when you reconnect.</div>');
};
window.render = render; window.toast = toast;
window.addEventListener('online', () => render());
window.addEventListener('offline', () => render());
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js');
