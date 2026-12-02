import { CloudAPI, cloudSession } from '../services/cloud-api.js';
import { cloudConfig } from '../services/cloud-config.js';
import { cloudRecordID, vaultKeys } from '../services/cloud-crypto.js';
import { openCloudStore } from '../services/cloud-store.js';
import { CloudSync, cloudRows, emptyCloudState } from '../services/cloud-sync.js';
import {bindMoneyFields, displayCents, readCents as cents} from './money-input.js';
import * as L from '../domain/ledger.js';
import {loadState,saveLedger,savePair} from "../services/storage.js";
import * as C from '../services/crypto.js';
import { decodeBackup, encodeBackup, maxBackupBytes, mergeBackup, minimumBackupPasswordLength, planBackup } from '../services/backup.js';
const $=id=>document.getElementById(id), esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const today=()=>new Date(), current=()=>L.month(today()), mname=m=>L.date(m).toLocaleDateString('pt-BR',{month:'long',year:'numeric'});
const themeKey = 'jphinance-theme';
const themeOptions = [
  ['light', 'Esmeralda claro', '#006b3c', '#ffffff'],
  ['dark', 'Esmeralda escuro', '#a1efc7', '#101112'],
  ['terracotta-light', 'Terracota claro', '#b85c38', '#faf6f0'],
  ['terracotta-dark', 'Terracota escuro', '#e08a55', '#171412'],
  ['amethyst-light', 'Ametista claro', '#6843a6', '#f8f6fc'],
  ['amethyst-dark', 'Ametista escuro', '#b99af2', '#17131f'],
  ['petrol-ice', 'Azul petróleo claro', '#17646c', '#eef5f4'],
  ['petrol-dark', 'Azul petróleo escuro', '#83d0cd', '#111c20']
];
const themeNames = new Set(themeOptions.map(([id]) => id));
let theme = 'light';
try { const saved = localStorage.getItem(themeKey); if (themeNames.has(saved)) theme = saved; } catch {}
function setTheme(value) {
  theme = themeNames.has(value) ? value : 'light';
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]').content = themeOptions.find(([id]) => id === theme)[3];
  try { localStorage.setItem(themeKey, theme); } catch {}
}
setTheme(theme);
let rows={},pair=null,blocked=false,device,active='home',selected=current(),day=null,busy=false,pending=false,pairing=false,handler;
try{({rows,pair,device}=loadState())}catch{blocked=true;$('status').textContent='Erro ao abrir dados locais';}
let backupMessage = "";
const status=s=>$('status').textContent=s;
const cloudAPI = cloudConfig && !location.hostname.endsWith('.github.io') ? new CloudAPI(cloudConfig) : null;
let cloudLoading = !!cloudAPI;
let cloudStore, cloud, cloudDraft, proposedVault;
let cloudMessage = '';
let submittingAccount = false;
const authRedirect = new URLSearchParams(location.hash.slice(1));
if (authRedirect.has('access_token') || authRedirect.has('error')) {
  history.replaceState(history.state, '', location.pathname + location.search);
}

async function persist(next, goalDelta) {
  if (cloudLoading) throw Error('Aguarde a abertura da conta.');
  if (cloud) {
    await cloud.replaceRows(rows, next, goalDelta);
    return;
  }
  if (blocked) throw Error('Dados locais bloqueados.');
  saveLedger(next);
  rows = next;
}

async function set(id, value, goalDelta) {
  const clock = Object.values(rows).reduce((highest, entry) => Math.max(highest, entry.clock), 0);
  await persist({...rows, [id]: {clock: clock + 1, device, value}}, goalDelta);
  render();
  sync();
}

async function sync() {
  if (cloudLoading) return;
  if (cloud) {
    const current = cloud;
    if (current.running) return;
    status('Sincronizando…');
    try {
      await current.synchronize();
      if (cloud !== current) return;
      const conflicts = current.state.queue.filter(op => op.conflict).length;
      status(conflicts ? 'Alterações para revisar' : current.state.queue.length ? 'Sincronização pendente' : 'Sincronizado');
    } catch (error) {
      if (cloud === current) status(error.message === 'Entre novamente na sua conta.'
        ? error.message : 'Salvo no aparelho · sincronização pendente');
    }
    return;
  }
  if (!pair || blocked || pairing) return;
  if (busy) { pending = true; return; }
  busy = true;
  status('Sincronizando…');
  try {
    const {token,key} = await C.syncKeys(pair.secret);
    let tries = 0;
    do {
      pending = false;
      const remote = await C.request(pair.origin, {token, op:'get'});
      if (!Number.isSafeInteger(remote.rev)) throw Error('Revisão inválida');
      const other = await C.open(remote.blob,key);
      if (cloud) return;
      const combined = pair.keepLocal ? L.mergeOnRelink(rows,other,device) : L.merge(rows,other);
      saveLedger(combined);
      rows = combined;
      render();
      if (Object.keys(combined).length !== Object.keys(other).length ||
          Object.keys(combined).some(id => combined[id].clock !== other[id]?.clock || combined[id].device !== other[id]?.device)) {
        const packet = await C.seal(combined,key);
        if (cloud) return;
        const reply = await C.request(pair.origin,{token,op:'put',rev:remote.rev,blob:packet});
        if (reply.conflict) pending = true;
        else if (reply.rev !== remote.rev+1) throw Error('Revisão inválida');
      }
      if (pair.keepLocal && !pending && !cloud) {
        const {keepLocal,...verified} = pair;
        savePair(verified);
        pair = verified;
      }
    } while (!cloud && pending && ++tries < 5);
    if (!cloud) status(pending ? 'Sincronização pendente' : 'Sincronizado');
  } catch {
    if (!cloud) status('Salvo localmente · sync pendente');
  } finally {
    busy = false;
  }
}
const paths={home:'M3 10 12 3l9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z',agenda:'M8 2v4m8-4v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z',monthly:'M20 8a8 8 0 0 0-14-3L3 8m0-5v5h5m-4 8a8 8 0 0 0 14 3l3-3m0 5v-5h-5',goal:'M21 12a9 9 0 1 1-9-9m5 9a5 5 0 1 1-5-5m0 5 9-9m-5 0h5v5',savings:'m3 7 9-4 9 4-9 4Zm0 0v10l9 4 9-4V7M12 11v10',settings:'M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4m-6 2v4',plus:'M12 5v14M5 12h14',minus:'M5 12h14',edit:'m16 3 5 5-12 12-6 1 1-6Zm-2 2 5 5',delete:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',left:'m14 6-6 6 6 6',right:'m10 6 6 6-6 6',sync:'M20 8a8 8 0 0 0-14-3L3 8m0-5v5h5m-4 8a8 8 0 0 0 14 3l3-3m0 5v-5h-5',pair:'m10 13 4-4m-6 6-2 2a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0m0 2 2-2a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0',budget:'M3 7h18v13H3V5a2 2 0 0 1 2-2h13v4m3 5h-6v4h6'};
const icon=name=>`<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]||paths.plus}"/></svg>`;
const pages = [['home', 'Resumo'], ['agenda', 'Gastos'], ['savings', 'Reservas'], ['settings', 'Ajustes']];
const sections = {
  agenda: [['agenda', 'Agenda'], ['monthly', 'Fixos']],
  savings: [['savings', 'Caixinhas'], ['goal', 'Metas']]
};
const lastSection = {agenda: 'agenda', savings: 'savings'};
const groupOf = id => id === 'monthly' ? 'agenda' : id === 'goal' ? 'savings' : id;

function sectionPicker(group) {
  const tabs = sections[group];
  if (!tabs) return '';
  const buttons = tabs.map(([id, label]) =>
    `<button data-action="page" data-arg="${id}" aria-pressed="${active === id}">${label}</button>`
  ).join('');
  return `<div class="section-picker" role="group" aria-label="${group === 'agenda' ? 'Gastos' : 'Reservas'}" style="--section:${tabs.findIndex(([id]) => id === active)}">${buttons}</div>`;
}
const button=(label,action,arg='',cls='')=>{const name=action==='month'?(Number(arg)<0?'left':'right'):({expense:arg?'edit':'plus',recurring:'plus',deposit:'plus',withdraw:'minus',addGoal:'plus',withdrawGoal:'minus',deleteBox:'delete',editGoal:'edit',rename:'edit',delete:'delete',goal:'goal',budget:'budget',sync:'sync',pair:'pair'})[action];const text=String(label).replace(/^\+\s*/, '');return `<button class="${cls}" data-action="${action}" data-arg="${esc(arg)}" ${action==='month'?`aria-label="${Number(arg)<0?'Mês anterior':'Próximo mês'}"`:''}>${name?icon(name):''}${action==='month'?'':`<span>${esc(text)}</span>`}</button>`;};
const card=(title,body,cls='')=>`<section class="card ${cls}">${title?`<h2>${esc(title)}</h2>`:''}${body}</section>`;
const big=(n)=>`<div class="amount ${n<0?'negative':'mint'}">${L.money(n)}</div>`;
const row=(label,cents)=>`<div class="row entry"><span>${esc(label)}</span><strong>${L.money(cents)}</strong></div>`;
const expenseRow=e=>`<div class="expense-entry entry"><div class="expense-info"><strong title="${esc(e.title)}">${esc(e.title)}</strong><small>${esc(e.category)} · ${L.fromSwift(e.date).toLocaleDateString('pt-BR')}${e.monthlyRates?.length?' · Mensal':''}</small></div><div class="expense-controls"><strong>${L.money(e.cents)}</strong><div class="expense-actions">${button('Editar','expense',e.id)}${button('Excluir','delete',e.id,'danger')}</div></div></div>`;
function appearanceCard() {
  const swatch = (accentColor, backgroundColor) =>
    `<span class="theme-swatch" style="--preview-accent:${accentColor};--preview-bg:${backgroundColor}" aria-hidden="true"></span>`;
  const options = themeOptions.map(([id, label, color, surface]) =>
    `<button type="button" data-action="theme" data-arg="${id}" aria-pressed="${theme === id}">
      ${swatch(color, surface)}<span>${label}</span><span class="theme-check" aria-hidden="true">✓</span>
    </button>`).join('');
  return card('Aparência', `<div class="theme-options" role="group" aria-label="Escolher tema">${options}</div>`);
}

function render(){const expenses=L.entries(rows,current()),spent=L.sum(expenses),budget=L.value(rows.budget,'budget')||0,goal=L.value(rows.goal,'goal'),savings=L.deposits(rows);let html='';if(!$('nav').children.length)$('nav').innerHTML=`<div class="nav-indicator" style="--tab:${pages.findIndex(([id])=>id===active)}"></div>`+pages.map(([id,label])=>`<button class="${active===id?'active':''}" data-action="group" data-arg="${id}" ${active===id?'aria-current="page"':''}>${icon(id)}<span>${label}</span></button>`).join('');updateNavIndicator();for(const tab of $('nav').querySelectorAll('button')){const chosen=tab.dataset.arg===groupOf(active);tab.classList.toggle('active',chosen);if(chosen)tab.setAttribute('aria-current','page');else tab.removeAttribute('aria-current')}
if(active==='home'){const totals={};for(const e of expenses)totals[e.category]=(totals[e.category]||0)+e.cents;html=`${card('Disponível neste mês',big(budget-spent)+`<div class="row"><div><small>Orçamento</small><strong>${L.money(budget)}</strong></div><div><small>Gastos</small><strong>${L.money(spent)}</strong></div></div><div class="actions">${button('+ Novo gasto','expense','','primary')}${button('Orçamento','budget')}</div>`,'hero')}<div class="grid">${card('Por categoria',Object.entries(totals).map(([k,v])=>`<div class="row"><span>${esc(k)}</span><strong>${L.money(v)}</strong></div><div class="bar" style="width:${100*v/Math.max(1,spent)}%"></div>`).join('')||'<p>Nenhum gasto neste mês.</p>')}${card('Caixinhas',big(L.sum(savings))+button('Abrir caixinhas','page','savings'))}${card('Últimos gastos',expenses.filter(e=>L.stamp(L.fromSwift(e.date))<=L.stamp(today())).slice(0,4).map(expenseRow).join('')||'<p>Seus lançamentos aparecem aqui.</p>')}</div>`;}
if(active==='agenda'){const es=L.entries(rows,selected),first=L.date(selected),days=new Date(first.getFullYear(),first.getMonth()+1,0).getDate();let cells=['D','S','T','Q','Q','S','S'].map(s=>`<small>${s}</small>`).join('')+'<span></span>'.repeat(first.getDay());for(let d=1;d<=days;d++)cells+=button(d,'day',d,(day===d?'chosen ':'')+(es.some(e=>L.fromSwift(e.date).getDate()===d)?'marked':''));const filtered=day?es.filter(e=>L.fromSwift(e.date).getDate()===day):es;html=`<h1>Agenda</h1>${card('',`<div class="row month">${button('‹','month',-1)}<strong>${mname(selected)}</strong>${button('›','month',1)}</div><div class="calendar">${cells}</div><div class="actions">${button('Mês inteiro','day','')}${button('+ Gasto','expense','','primary')}</div>`)}${card(day?'Dia '+day:'Mês inteiro',big(L.sum(filtered))+filtered.map(expenseRow).join('')+(filtered.length?'':'<p>Nenhum lançamento.</p>')+row('Mês anterior',L.sum(L.entries(rows,L.shift(selected,-1)))))}`;}
if(active==='monthly'){const es=L.expenseRoots(rows).filter(e=>e.monthlyRates?.length&&e.endsBefore==null).map(e=>L.occurrence(e,Math.max(current(),e.monthlyRates[0].start))).filter(Boolean);html=`<h1>Gastos fixos</h1>${card('Total deste mês',big(L.sum(expenses.filter(e=>e.monthlyRates?.length)))+button('+ Nova cobrança','recurring','','primary'))}${card('Cobranças mensais',es.map(expenseRow).join('')||'<p>Nenhuma cobrança cadastrada.</p>')}`;}
if(active==='goal'){let body=button('Criar meta','goal','','primary');if(goal){const remain=Math.max(0,goal.target-goal.saved),deadline=L.fromSwift(goal.deadline),months=Math.max(1,(deadline.getFullYear()-today().getFullYear())*12+deadline.getMonth()-today().getMonth()+1),avg=Math.ceil(remain/months),now=Math.min(avg,Math.max(0,budget-spent)),future=months>1?Math.ceil((remain-now)/(months-1)):0;body=`<h2>${esc(goal.title)}</h2>${big(goal.saved)}<progress max="${Math.max(1,goal.target)}" value="${Math.min(goal.saved,goal.target)}"></progress><p>De ${L.money(goal.target)} · até ${deadline.toLocaleDateString('pt-BR')}</p><p>${esc(goal.notes)}</p>${savingsActions(true)}`+`</section>${card('Plano de economia',remain===0?'<p>Meta alcançada!</p>':L.stamp(deadline)<L.stamp(today())?'<p>Prazo encerrado.</p>':row('Falta guardar',remain)+row('Reserve neste mês',now)+(months>1?row('Por mês depois',future):'')+row('Valor ainda sem cobertura',months===1?remain-now:Math.max(0,future-(budget-spent)-L.sum(expenses.filter(e=>!e.fixed&&e.category!=='Gastos fixos')))))}<section hidden>`;}html=`<h1>Minha meta</h1>${card('',body)}`;}
if(active==='savings'){
  const groups=new Map();
  for(const item of savings){
    if(!groups.has(item.box)) groups.set(item.box,[]);
    groups.get(item.box).push(item);
  }
  const boxes=[...groups].map(([name,items])=>{
    const history=items.map(item=>{
      const date=L.date(Math.floor(item.day/100),item.day%100).toLocaleDateString('pt-BR');
      return `<div class="row entry"><span>${item.cents<0?'Retirada':'Depósito'}<small>${date}</small></span><strong>${L.money(item.cents)}</strong></div>`;
    }).join('');
    return card(name,big(L.sum(items))+savingsActions(false,name)+`<details><summary>Ver histórico</summary>${history}</details>`);
  }).join('');
  html=`<h1>Caixinhas</h1>${card('Total guardado',big(L.sum(savings))+button('Nova caixinha','deposit','','primary'),'hero')}${boxes||'<p>Crie sua primeira caixinha.</p>'}`;
}
if(active==='settings')html=`<h1>Ajustes</h1>${accountCard()}${backupCard()}${cloud ? '' : card('Sincronização',`<p>${pair?'Conectado a '+esc(pair.origin):'Cole o mesmo link privado usado no Mac.'}</p><div class="actions sync-actions">${button(pair?'Alterar link de sincronização':'Conectar link','pair','','primary')}${pair?button('Sincronizar agora','sync'):''}</div><p>Os dados compartilhados são criptografados antes do envio. O navegador precisa ter acesso ao servidor de sincronização.</p>`)}<div class="settings-last-row">${card('Instalar no iPhone','<p>Abra no Safari, toque em Compartilhar → Adicionar à Tela de Início. Abra pelo novo ícone.</p><p>Seus registros são salvos neste aparelho.</p>')}${appearanceCard()}</div>`;
const group = groupOf(active);
if (sections[group]) {
  const label = pages.find(([id]) => id === group)[1];
  const body = html.replace(/^<h1>[^<]*<\/h1>/, '');
  $('screen').innerHTML = `<h1>${label}</h1>${sectionPicker(group)}<div class="section-content">${body}</div>`;
} else {
  $('screen').innerHTML = html;
}}
const field=(name,label,type='text',v='',extra='')=>`<label>${label}<input name="${name}" type="${type}" value="${esc(v)}" ${extra}></label>`;
const moneyField=(name,label,v=0)=>field(name,label,'text',displayCents(v),'data-money inputmode="numeric" autocomplete="off" required');
const reducedMotion=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
let savedScroll=0,closingEditor=false,pageMotion=null,queuedPage=null;
function modal(title,fields,fn,submitLabel='Salvar'){
  const editor=$('editor');
  $('form-title').textContent=title;$('fields').innerHTML=fields;$('error').textContent='';handler=fn;
  const submit = $('form').querySelector('[type=submit]');
  submit.hidden = false;
  submit.disabled = false;
  submit.textContent = submitLabel;
  $('cancel').textContent = 'Cancelar';
  bindMoneyFields($('fields'));
  savedScroll=window.scrollY;
  document.body.style.top=`-${savedScroll}px`;
  document.body.classList.add('modal-open');
  editor.showModal();editor.scrollTop=0;
}
async function closeEditor(){
  const editor=$('editor');if(!editor.open||closingEditor||submittingAccount)return;
  closingEditor=true;
  try{
    if(!reducedMotion())await editor.animate([{transform:'translateY(0)',opacity:1},{transform:'translateY(48px)',opacity:0}],{duration:240,easing:'cubic-bezier(.4,0,1,1)'}).finished;
  }finally{editor.close();handler=null;closingEditor=false;}
}
$('editor').addEventListener('cancel',event=>{event.preventDefault();closeEditor()});
$('editor').addEventListener('close',()=>{
  document.body.classList.remove('modal-open');document.body.style.top='';window.scrollTo(0,savedScroll);
});
function updateNavIndicator(){
  const nav=$('nav'),indicator=nav.querySelector('.nav-indicator');
  const tab=nav.querySelector(`[data-arg="${groupOf(active)}"]`);
  if(!tab||!indicator)return;
  indicator.style.width=`${tab.offsetWidth}px`;
  indicator.style.transform=`translate3d(${tab.offsetLeft-7}px,0,0)`;
}
window.addEventListener('resize',updateNavIndicator);
async function changePage(id){
  if(pageMotion){queuedPage=id;return;}
  if(active===id)return;
  const group = groupOf(id), previousGroup = groupOf(active);
  if (sections[group]) lastSection[group] = id;
  if (group === previousGroup) {
    active = id;
    render();
    const picker = document.querySelector('.section-picker');
    const selectedTab = picker.querySelector('[aria-pressed="true"]');
    selectedTab.focus({preventScroll:true});
    if (!reducedMotion()) {
      const direction = sections[group][0][0] === id ? -1 : 1;
      document.querySelector('.section-content').animate([
        {opacity: 0, transform: `translateX(${direction * 12}px)`},
        {opacity: 1, transform: 'none'}
      ], {duration: 200, easing: 'ease-out'});
      picker.animate([{'--section': direction > 0 ? '0' : '1'}, {'--section': direction > 0 ? '1' : '0'}], {duration: 200, easing:'ease-out'});
    }
    return;
  }
  const direction=pages.findIndex(([key])=>key===group)>pages.findIndex(([key])=>key===previousGroup)?1:-1;
  // When scrolled, the header also changes position as the destination opens at the top.
  const screen = window.scrollY > 0 ? ($('page-content') || $('screen')) : $('screen');
  const rect = screen.getBoundingClientRect();
  let layer=null,outgoing=null;
  if(!reducedMotion()){
    // Keep the old screen visible while the new screen pushes it away.
    layer=document.createElement('div');layer.className='page-transition-layer';
    layer.setAttribute('aria-hidden','true');layer.inert=true;
    outgoing=screen.cloneNode(true);outgoing.removeAttribute('id');
    outgoing.querySelectorAll('[id]').forEach(el=>el.removeAttribute('id'));
    outgoing.className='page-outgoing';
    Object.assign(outgoing.style,{position:'absolute',top:`${rect.top}px`,left:`${rect.left}px`,width:`${rect.width}px`,margin:'0'});
    layer.append(outgoing);document.body.append(layer);
  }
  active=id;render();window.scrollTo({top:0,behavior:'instant'});
  if(!layer)return;
  const distance=document.documentElement.clientWidth;
  const timing={duration:200,easing:'linear',fill:'both'};
  screen.classList.add('page-moving');
  const incoming=screen.animate([{transform:`translate3d(${direction*distance}px,0,0)`},{transform:'translate3d(0,0,0)'}],timing);
  const leaving=outgoing.animate([{transform:'translate3d(0,0,0)'},{transform:`translate3d(${-direction*distance}px,0,0)`}],timing);
  pageMotion=incoming;
  try{await Promise.all([incoming.finished,leaving.finished]);}catch{}finally{
    incoming.cancel();leaving.cancel();layer.remove();screen.classList.remove('page-moving');pageMotion=null;
    const next=queuedPage;queuedPage=null;if(next&&next!==active)changePage(next);
  }
}

function editExpense(id, recurring = false) {
  const root = L.value(rows[id], 'expense');
  const firstRate = root?.monthlyRates?.[0];
  const rateMonth = Math.max(current(), firstRate?.start || 0);
  const expense = root && (L.occurrence(root, rateMonth) || root);
  recurring ||= !!firstRate;
  const initialDate = expense ? L.fromSwift(expense.date) : day && active === 'agenda' ? L.date(selected, day) : today();
  const categories = L.categories.map(category =>
    `<option ${category === expense?.category ? 'selected' : ''}>${esc(category)}</option>`
  ).join('');
  const fields = field('title', 'Nome', 'text', expense?.title || '', 'required maxlength="120"')
    + moneyField('amount', 'Valor (R$)', expense?.cents || 0)
    + `<label>Categoria<select name="category">${categories}</select></label>`
    + field('date', recurring ? 'Início da cobrança' : 'Data', 'date', L.iso(initialDate), 'required')
    + (recurring
      ? field('due', 'Dia da cobrança', 'number', expense?.day || initialDate.getDate(), 'min="1" max="31" required')
      : '<label><input type="checkbox" name="fixed">Fixo</label>');
  modal(root ? 'Editar gasto' : recurring ? 'Nova cobrança' : 'Novo gasto', fields, form => {
    const title = form.get('title').trim();
    const value = cents(form.get('amount'));
    const date = L.parseDate(form.get('date'));
    const category = form.get('category');
    if (!title || value <= 0 || !Number.isFinite(date.getTime())) throw Error('Preencha os dados do gasto.');
    const monthly = recurring || form.has('fixed');
    const key = id || L.uuid();
    let next = {...root, id: key, title, cents: value, category, date: L.swift(date),
      fixed: monthly || !!root?.fixed, civilDay: L.stamp(date)};
    if (monthly) {
      const start = firstRate ? rateMonth : L.month(date);
      const due = recurring ? Number(form.get('due')) : date.getDate();
      const rate = {start, title, cents: value, day: due, category};
      const rates = (root?.monthlyRates || []).filter(item => item.start !== start);
      next = {...(firstRate ? root : next), monthlyRates: [...rates, rate].sort((a,b) => a.start-b.start)};
    }
    return set(key, L.content('expense', next));
  });
}
function savingsActions(isGoal, name='') {
  return '<div class="actions savings-actions">'
    +button('Guardar',isGoal?'addGoal':'deposit',name)
    +button('Retirar',isGoal?'withdrawGoal':'withdraw',name)
    +button('Editar',isGoal?'editGoal':'rename',name)
    +button('Excluir',isGoal?'delete':'deleteBox',isGoal?'goal':name,'danger')+'</div>';
}

function moveGoalMoney(withdraw) {
  const goal=L.value(rows.goal,'goal');
  if(!goal) throw Error('Esta meta não existe mais.');
  modal(withdraw?'Retirar da meta':'Guardar na meta',
    moneyField('amount','Valor (R$)')+`<p>Saldo na meta: ${L.money(goal.saved)}</p>`, form=>{
      const current=L.value(rows.goal,'goal');
      if(!current) throw Error('Esta meta não existe mais.');
      const saved=L.balanceAfterMovement(current.saved,cents(form.get('amount')),withdraw);
      return set('goal',L.content('goal',{...current,saved}), saved - current.saved);
    });
}

function moveBoxMoney(id, withdraw) {
  const title=withdraw?'Retirar da caixinha':id?'Guardar na caixinha':'Nova caixinha';
  const fields=(id?`<p>${esc(id)} · Saldo: ${L.money(L.sum(L.deposits(rows).filter(item=>item.box===id)))}</p>`:
    field('box','Nome da caixinha','text','','required maxlength="64"'))+moneyField('amount','Valor (R$)')
    +field('date','Data','date',L.iso(today()),'required');
  modal(title,fields,form=>{
    const name=id||form.get('box').trim().normalize('NFC');
    const items=L.deposits(rows);
    if(!name) throw Error('Informe um nome para a caixinha.');
    if(id && !items.some(item=>item.box===id)) throw Error('Esta caixinha não existe mais.');
    if(!id && items.some(item=>item.box.toLocaleLowerCase('pt-BR')===name.toLocaleLowerCase('pt-BR')))
      throw Error('Já existe uma caixinha com esse nome.');
    const amount=cents(form.get('amount'));
    L.balanceAfterMovement(L.sum(items.filter(item=>item.box===name)),amount,withdraw);
    const day=L.parseDate(form.get('date'));
    if(!Number.isFinite(day.getTime())) throw Error('Informe uma data válida.');
    return set(L.depositKey(name,day),L.content('budget',withdraw?-amount:amount));
  });
}

async function action(a,id){if(a==='theme'){
  setTheme(id);
  render();
  $('screen').querySelector('.theme-options [aria-pressed="true"]')?.focus({preventScroll: true});
}else if(a==='group'){changePage(lastSection[id] || id)}else if(a==='page'){changePage(id)}else if(a==='month'){selected=L.shift(selected,Number(id));day=null;render()}else if(a==='day'){day=id?Number(id):null;render()}else if(a==='expense'||a==='recurring')editExpense(id,a==='recurring');else if(a==='budget')modal('Orçamento mensal',moneyField('amount','Orçamento (R$)',L.value(rows.budget,'budget')||0),f=>set('budget',L.content('budget',cents(f.get('amount')))));else if(a==='addGoal'||a==='withdrawGoal')moveGoalMoney(a==='withdrawGoal');else if(a==='goal'||a==='editGoal'){const g=L.value(rows.goal,'goal');modal('Minha meta',field('title','Objetivo','text',g?.title||'','required')+moneyField('target','Valor alvo',g?.target||0)+(g?'':moneyField('saved','Já guardado',0))+field('deadline','Prazo','date',L.iso(g?L.fromSwift(g.deadline):today()),'required')+field('notes','Observações','text',g?.notes||''),f=>{const target=cents(f.get('target'));if(!target||!f.get('title').trim())throw Error('Informe um objetivo e valor.');return set('goal',L.content('goal',{title:f.get('title').trim(),target,saved:g?(L.value(rows.goal,'goal')?.saved??g.saved):cents(f.get('saved')),deadline:L.swift(L.parseDate(f.get('deadline'))),notes:f.get('notes')}));});}else if(a==='rename')modal('Renomear caixinha',field('name','Novo nome','text',id,'required maxlength="64"'),async f=>{await persist(L.renameBox(rows,id,f.get('name'),device));render();sync()});else if(a==='deposit'||a==='withdraw')moveBoxMoney(id,a==='withdraw');else if(a==='deleteBox'){
  if(!confirm('Excluir a caixinha “'+id+'” e todo o seu histórico?'))return;
  await persist(L.deleteBox(rows,id,device));render();sync();
}else if(a==='delete'){if(!confirm('Excluir este registro?'))return;const e=L.value(rows[id],'expense');await set(id,e?.monthlyRates?.length?L.content('expense',{...e,endsBefore:Math.min(e.endsBefore||Infinity,current())}):L.content('deleted'));}else if(a==='sync')sync();else if(a==='pair')editPair();
  else if(a==='exportBackup')editExportBackup();
  else if(a==='importBackup')editImportBackup();
  else if(a.startsWith('account'))await accountAction(a, id);
}
function backupCard() {
  return card('Backup dos dados',
    '<p>Salve ou restaure seus dados com um arquivo protegido por senha, compatível com o Mac e o PWA.</p>'
    + '<div class="actions">' + button('Exportar backup', 'exportBackup') + button('Importar backup', 'importBackup') + '</div>'
    + (backupMessage ? '<p role="status">' + esc(backupMessage) + '</p>' : ''));
}

function editExportBackup() {
  const passwordField = field('password', 'Senha do backup', 'password', '', 'required autocomplete="new-password"');
  const confirmation = field('confirmation', 'Confirme a senha', 'password', '', 'required autocomplete="new-password"');
  modal('Exportar backup', '<p>Crie uma senha de pelo menos 8 caracteres e guarde-a para restaurar o backup.</p>'
    + passwordField + confirmation, prepare, 'Preparar backup');

  async function prepare(form) {
    if (blocked && !cloud) throw Error('Não foi possível acessar os dados locais.');
    const password = form.get('password').normalize('NFC');
    if (Array.from(password).length < minimumBackupPasswordLength) throw Error('Use pelo menos 8 caracteres.');
    if (password !== form.get('confirmation').normalize('NFC')) throw Error('As senhas precisam ser iguais.');
    const json = await encodeBackup(rows, password);
    if (handler !== prepare || closingEditor || !$('editor').open) return false;
    const url = URL.createObjectURL(new Blob([json], {type: 'application/json'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'Jphinance-backup-' + L.stamp(today()) + '.json';
    link.textContent = 'Baixar backup';
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.append(link);
    $('fields').replaceChildren(actions);
    $('form').querySelector('[type=submit]').hidden = true;
    $('cancel').textContent = 'Fechar';
    $('editor').addEventListener('close', () => setTimeout(() => URL.revokeObjectURL(url), 1000), {once: true});
    link.focus();
    return false;
  }
}

function editImportBackup() {
  const fileField = '<label>Arquivo de backup<input name="backup" type="file" accept=".json,application/json" required></label>';
  const password = field('password', 'Senha do backup', 'password', '', 'required autocomplete="off"');
  modal('Importar backup', fileField + password, readBackup, 'Ver prévia');

  async function readBackup(form) {
    if (blocked && !cloud) throw Error('Não foi possível acessar os dados locais.');
    const file = form.get('backup');
    if (file.size > maxBackupBytes) throw Error('O backup excede o limite de 32 MB.');
    const backup = await decodeBackup(await file.text(), form.get('password'));
    if (handler !== readBackup || closingEditor || !$('editor').open) return false;
    previewBackup(backup, planBackup(rows, backup));
    return false;
  }
}

function previewBackup(backup, plan) {
  const { additions, conflicts, unchanged } = plan;
  let fields = '<p>Novos: ' + additions.length + ' · Iguais: ' + unchanged + ' · Conflitos: ' + conflicts.length + '</p>';
  if (conflicts.length) {
    fields += '<label>Registros em conflito<select name="conflicts"><option value="keep">Manter os dados atuais</option>'
      + '<option value="backup">Usar a versão do arquivo</option></select></label>'
      + '<p>Usar a versão do arquivo pode excluir ou restaurar registros em conflito.</p>';
  }
  if (!additions.length && !conflicts.length) fields += '<p>Nenhum registro será alterado.</p>';
  $('fields').innerHTML = fields;
  const submit = $('form').querySelector('[type=submit]');
  submit.textContent = 'Importar dados';
  submit.disabled = false;
  submit.hidden = !additions.length && !conflicts.length;
  if (submit.hidden) $('cancel').textContent = 'Fechar';
  handler = async form => {
    const current = planBackup(rows, backup);
    if (JSON.stringify(current) !== JSON.stringify(plan)) {
      previewBackup(backup, current);
      $('error').textContent = 'Os dados locais mudaram. Confira a prévia atualizada antes de importar.';
      return false;
    }
    const result = mergeBackup(rows, backup, plan, form.get('conflicts') === 'backup', device);
    if (result.count) await persist(result.rows);
    backupMessage = result.count ? 'Importação concluída. Registros alterados: ' + result.count + '.' : 'Nenhum registro foi alterado.';
    render();
    if (result.count) sync();
  };
}

function editPair() {
  const title = pair ? 'Alterar link de sincronização' : 'Conectar aparelhos';
  const help = pair ? '<p>Ao salvar, seus registros locais serão sincronizados com o cofre do novo link.</p>' : '';
  modal(title, help + field('link', 'Link privado', 'password', '', 'required autocomplete="off" autocapitalize="off" spellcheck="false"'), async form => {
    if (blocked) throw Error('Não foi possível abrir os dados locais.');
    if (busy || pairing) throw Error('Aguarde a sincronização atual e tente novamente.');
    const next = C.parseLink(form.get('link'));
    const editor = $('editor');
    let canceled = false;
    const cancel = () => { canceled = true; };
    editor.addEventListener('close', cancel, {once:true});
    pairing = true;
    try {
      const {token,key} = await C.syncKeys(next.secret);
      const reply = await C.request(next.origin, {token, op:'get'});
      if (!Number.isSafeInteger(reply.rev) || reply.rev < 0 || (reply.rev > 0 && !reply.blob)) throw Error('Servidor incompatível.');
      await C.open(reply.blob, key);
      if (canceled || !editor.open) return;
      if (pair && (pair.origin !== next.origin || pair.secret !== next.secret)) next.keepLocal = true;
      else if (pair?.keepLocal) next.keepLocal = true;
      savePair(next);
      pair = next;
    } catch (err) {
      if (err instanceof TypeError) throw Error('Não foi possível acessar o servidor. Confira o link e a conexão.');
      throw err;
    } finally {
      pairing = false;
      editor.removeEventListener('close', cancel);
    }
    render();
    sync();
  });
}

document.addEventListener('click', event => {
  const control = event.target.closest('[data-action]');
  if (control) action(control.dataset.action, control.dataset.arg).catch(error => alert(error.message));
});
$('cancel').onclick = () => closeEditor();
$('form').onsubmit = async event => {
  event.preventDefault();
  const submit = event.target.querySelector('[type=submit]');
  const submitted = handler;
  if (!submitted || submit.disabled || submit.hidden || closingEditor) return;
  $('error').textContent = '';
  submit.disabled = true;
  try {
    const result = await submitted(new FormData(event.target));
    if (result !== false && submitted === handler) await closeEditor();
  } catch (error) {
    if (submitted === handler) $('error').textContent = error.message || 'Não foi possível concluir.';
  } finally {
    if (submitted === handler) submit.disabled = false;
  }
};
window.addEventListener('online',sync);document.addEventListener('visibilitychange',()=>{if(!document.hidden)sync()});setInterval(sync,60000);render();restoreAccount();if('serviceWorker'in navigator)navigator.serviceWorker.register('./sw.js').catch(()=>{});

function accountCard() {
  if (!cloudAPI) return '';
  const message = cloudMessage ? '<p role="status">' + esc(cloudMessage) + '</p>' : '';
  const actions = controls => '<div class="actions">' + controls.join('') + '</div>';
  if (cloudLoading) return card('Conta', '<p>Abrindo dados deste aparelho…</p>');
  if (!cloudStore) return card('Conta', message);
  if (cloudDraft) return card('Conta', '<p>Abrindo sua conta…</p>');
  if (cloud) {
    const conflicts = cloud.state.queue.filter(item => item.conflict);
    const list = conflicts.map(op => {
      const local = describeCloudValue(op.value);
      const remote = describeCloudValue(cloud.state.heads[op.record]?.value);
      return '<div class="entry"><strong>' + esc(local) + '</strong><p>' +
        esc(op.conflict === 'balance' ? 'Saldo insuficiente após sincronizar os outros aparelhos.' : 'Na conta: ' + remote) +
        '</p>' + actions([button('Usar versão da conta', 'accountKeepRemote', op.record),
          ...(op.conflict === 'balance' ? [] : [button('Enviar minha versão', 'accountKeepLocal', op.record)])]) + '</div>';
    }).join('');
    return card('Conta', '<p>' + esc(cloud.profile.session.email) + '</p>' + actions([
      button('Sincronizar agora', 'sync'), button('Renovar sessão', 'accountLogin'),
      button('Copiar dados locais', 'accountCopy'), button('Sair da conta', 'accountLogout')
    ]) + (cloud.state.queue.length ? '<p>Alterações pendentes: ' + cloud.state.queue.length + '</p>' : '') + message + list);
  }
  return card('Conta', actions([
    button('Entrar', 'accountLogin', '', 'primary'), button('Criar conta', 'accountSignup'),
    button('Confirmar e-mail', 'accountConfirm'), button('Esqueci minha senha', 'accountRecover')
  ]) + message);
}

function describeCloudValue(value) {
  if (!value || value.deleted) return 'Registro excluído';
  if (value.expense) return value.expense._0.title + ' · ' + L.money(value.expense._0.cents);
  if (value.goal) return value.goal._0.title + ' · ' + L.money(value.goal._0.saved);
  if (value.budget) return L.money(value.budget._0);
  return 'Registro';
}

async function restoreAccount() {
  if (!cloudAPI) return sync();
  try {
    cloudStore = await openCloudStore(cloudAPI.origin);
    const profile = await cloudStore.active();
    if (profile?.session && profile.keys && profile.keyTag) useAccount(profile);
  } catch {
    cloudMessage = 'Não foi possível abrir os dados da conta.';
  } finally {
    cloudLoading = false;
    render();
    sync();
    await handleAuthRedirect();
  }
}

async function handleAuthRedirect() {
  if (!cloudAPI || !cloudStore) return;
  const type = authRedirect.get('type');
  const access = authRedirect.get('access_token');
  if (authRedirect.has('error')) {
    cloudMessage = 'O link de e-mail expirou ou não pôde ser confirmado. Solicite uma nova mensagem.';
  } else if (access && ['signup', 'email'].includes(type)) {
    cloudMessage = 'E-mail confirmado. Entre com o e-mail e a senha que você escolheu.';
  } else if (access && type === 'recovery') {
    try {
      const user = await cloudAPI.user(access);
      if (!user?.email) throw Error('O link de recuperação não contém uma conta válida.');
      recoveryModal(user.email, {access_token: access});
    } catch (error) {
      cloudMessage = error.message;
    }
  }
  render();
}

function useAccount(profile) {
  if (cloud) cloud.stopped = true;
  cloud = new CloudSync(cloudAPI, cloudStore, profile, account => {
    if (cloud === account) { rows = account.rows; render(); }
  });
  cloudDraft = null;
  proposedVault = null;
  rows = cloud.rows;
}

async function openAccount(session) {
  if (cloud && cloud.user !== session.user) throw Error('Saia da conta atual antes de entrar em outra.');
  const profile = await cloudStore.profile(session.user);
  if (profile?.keys && profile.keyTag) {
    await cloud?.running?.catch(() => {});
    useAccount(await cloudStore.update(session.user, current => ({...current, session}), true));
    render();
    sync();
    return;
  }
  const proposed = crypto.getRandomValues(new Uint8Array(32));
  const answer = await cloudAPI.accountKey(session.access, L.b64(proposed));
  const master = L.un64(answer?.key);
  if (master.length !== 32) throw Error('Não foi possível abrir os dados da conta.');
  const keys = await vaultKeys(master);
  const next = await cloudStore.update(session.user, old => ({
    user: session.user, session, keys, keyTag: answer.key,
    state: old?.keyTag === answer.key ? old.state : emptyCloudState(),
    legacy: old?.keyTag ? old.legacy : old?.keys ? {keys: old.keys, state: old.state} : null
  }), true);
  useAccount(next);
  if (next.legacy?.state) {
    const legacyRows = cloudRows(next.legacy.state);
    if (Object.keys(legacyRows).length) await cloud.replaceRows({}, legacyRows);
    await cloud.update(profile => { profile.legacy = null; });
  }
  render();
  sync();
}

async function startMfa(session) {
  const factors = await cloudAPI.factors(session.access);
  let factor = factors.find(item => item.factor_type === 'totp' && item.status === 'verified');
  let setup = null;
  if (!factor) {
    setup = await cloudAPI.enrollTotp(session.access);
    factor = setup;
  }
  if (!factor?.id) throw Error('Não foi possível preparar o Authenticator.');
  $('form-title').textContent = setup ? 'Configurar Authenticator' : 'Código do Authenticator';
  $('fields').innerHTML = (setup
    ? '<p>Escaneie o QR code no aplicativo Authenticator. Se preferir, digite a chave abaixo.</p>' +
      '<img class="totp-qr" alt="QR code do Authenticator" src="data:image/svg+xml;charset=utf-8,' +
      encodeURIComponent(setup.totp.qr_code) + '">' +
      '<p class="totp-secret">Chave: <strong>' + esc(setup.totp.secret) + '</strong></p>'
    : '<p>Digite o código de 6 dígitos exibido no seu Authenticator.</p>') +
    field('code', 'Código de 6 dígitos', 'text', '',
      'required inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code"');
  $('form').querySelector('[type=submit]').textContent = setup ? 'Ativar e entrar' : 'Entrar';
  $('form').querySelector('[type=submit]').disabled = false;
  $('error').textContent = '';
  handler = async form => {
    const challenge = await cloudAPI.challengeTotp(session.access, factor.id);
    const verified = await cloudAPI.verifyTotp(session.access, factor.id,
      challenge.id, form.get('code').trim());
    await openAccount(cloudSession({
      user: {id: session.user, email: session.email}, ...verified
    }));
  };
  return false;
}

async function enableVault(keys) {
  const {session} = cloudDraft;
  const profile = await cloudStore.update(session.user, old => ({
    user: session.user, session, keys, state: old?.state ?? emptyCloudState()
  }), true);
  useAccount(profile);
  render();
  sync();
}

const accountEmail = () => field('email', 'E-mail', 'email', '', 'required autocomplete="email"');
const accountPassword = (newPassword = false) => field('password', newPassword ? 'Nova senha' : 'Senha', 'password', '',
  newPassword ? 'required minlength="8" autocomplete="new-password"' : 'required autocomplete="current-password"');
const accountCode = () => field('code', 'Código ou link do e-mail', 'password', '',
  'required autocomplete="one-time-code" autocapitalize="off" spellcheck="false"')
  + '<p>Se recebeu um link, copie o endereço do botão do e-mail antes de abrir.</p>';

function recoveryModal(initialEmail = '', initialProof = null) {
  let email = initialEmail.trim();
  let proof = initialProof;
  const stepTwo = (sent = false) => {
    $('form-title').textContent = 'Escolha uma nova senha';
    $('fields').innerHTML = '<p class="account-step">Etapa 2 de 2 · Redefinir senha</p>' +
      '<p>' + (sent ? 'Se este e-mail estiver cadastrado, uma mensagem foi enviada para ' : 'Use a mensagem de ') +
      '<strong>' + esc(email) + '</strong>. ' + (initialProof ? 'Link verificado. Escolha sua nova senha.' :
        'Digite o código recebido ou cole o endereço original do link antes de abri-lo.') + '</p>' +
      (proof ? '' : accountCode()) + accountPassword(true) +
      field('confirmation', 'Confirme a nova senha', 'password', '', 'required minlength="8" autocomplete="new-password"') +
      (initialProof ? '' : '<button type="button" class="account-link" id="recovery-back">Voltar para o e-mail</button>');
    $('form').querySelector('[type=submit]').textContent = 'Salvar nova senha';
    $('form').querySelector('[type=submit]').disabled = false;
    $('error').textContent = '';
    $('editor').scrollTop = 0;
    if (!initialProof) {
      $('recovery-back').onclick = () => { proof = null; stepOne(); };
      $('fields').querySelector('[name=code]').addEventListener('input', () => { proof = null; });
    }
    handler = async form => {
      if (form.get('password') !== form.get('confirmation')) throw Error('As senhas precisam ser iguais.');
      submittingAccount = true;
      $('cancel').disabled = true;
      try {
        if (!proof) proof = await cloudAPI.verifyRecovery(email, form.get('code').trim());
        await cloudAPI.updatePassword(form.get('password'), proof);
        proof = null;
        cloudMessage = 'Senha redefinida. Entre com a nova senha.';
        render();
      } finally {
        submittingAccount = false;
        $('cancel').disabled = false;
      }
    };
  };
  const stepOne = () => {
    $('form-title').textContent = 'Recuperar senha';
    $('fields').innerHTML = '<p class="account-step">Etapa 1 de 2 · Solicitar e-mail</p>' +
      '<p>Informe o e-mail da conta. Você receberá uma mensagem para escolher uma nova senha.</p>' +
      field('email', 'E-mail da conta', 'email', email, 'required autocomplete="email"') +
      '<button type="button" class="account-link" id="recovery-existing">Já tenho o e-mail de recuperação</button>';
    $('form').querySelector('[type=submit]').textContent = 'Enviar e-mail';
    $('error').textContent = '';
    $('editor').scrollTop = 0;
    $('recovery-existing').onclick = () => {
      const input = $('fields').querySelector('[name=email]');
      if (!input.reportValidity()) return;
      email = input.value.trim();
      stepTwo();
    };
    handler = async form => {
      email = form.get('email').trim();
      submittingAccount = true;
      $('cancel').disabled = true;
      try {
        await cloudAPI.recover(email);
        stepTwo(true);
        return false;
      } finally {
        submittingAccount = false;
        $('cancel').disabled = false;
      }
    };
  };
  modal('Recuperar senha', '', () => false, 'Enviar e-mail');
  if (initialProof) stepTwo();
  else stepOne();
}

function accountModal(title, fields, submit, label) {
  modal(title, fields, async form => {
    submittingAccount = true;
    $('cancel').disabled = true;
    try {
      return await submit(form);
    } finally {
      submittingAccount = false;
      $('cancel').disabled = false;
    }
  }, label);
}

async function accountAction(action, id) {
  if (!cloudStore || $('editor').open) return;
  if (action === 'accountLogin') {
    accountModal('Entrar na conta', accountEmail() + accountPassword(), async form => {
      return startMfa(cloudSession(await cloudAPI.signIn(form.get('email').trim(), form.get('password'))));
    }, 'Entrar');
    const forgot = document.createElement('button');
    forgot.type = 'button';
    forgot.className = 'account-link';
    forgot.textContent = 'Esqueci minha senha';
    forgot.onclick = async () => {
      const email = $('fields').querySelector('[name=email]').value;
      await closeEditor();
      recoveryModal(email);
    };
    $('fields').append(forgot);
  } else if (action === 'accountSignup') {
    accountModal('Criar conta', accountEmail() + accountPassword(true), async form => {
      await cloudAPI.signUp(form.get('email').trim(), form.get('password'));
      cloudMessage = 'Se a conta for nova, abra o e-mail de confirmação e toque em “Confirm email address”. Se já confirmou a conta, nenhum novo e-mail será enviado: toque em Entrar e use a senha do primeiro cadastro.';
      render();
    }, 'Criar conta');
  } else if (action === 'accountConfirm') {
    accountModal('Confirmar e-mail', accountEmail() + accountCode(), async form => {
      return startMfa(cloudSession(await cloudAPI.confirm(form.get('email').trim(), form.get('code').trim())));
    }, 'Confirmar');
  } else if (action === 'accountRecover') {
    recoveryModal();
  } else if (action === 'accountCancel') {
    cloudDraft = null;
    proposedVault = null;
    render();
  } else if (action === 'accountCopy' && cloud) {
    const account = cloud;
    await account.synchronize();
    if (cloud !== account || !account.state.caughtUp) throw Error('Aguarde a sincronização da conta.');
    const local = loadState().rows;
    const added = Object.create(null);
    for (const [key, entry] of Object.entries(local)) {
      const id = await cloudRecordID(account.keys, key);
      if (!account.state.heads[id] && !account.state.queue.some(op => op.record === id)) added[key] = entry;
    }
    await account.replaceRows(account.rows, {...account.rows, ...added});
    cloudMessage = 'Registros locais novos preparados para sincronização: ' + Object.keys(added).length + '.';
    render();
    sync();
  } else if (action === 'accountKeepRemote' || action === 'accountKeepLocal') {
    await cloud?.resolve(id, action === 'accountKeepLocal');
    sync();
  } else if (action === 'accountLogout' && cloud) {
    const account = cloud;
    const token = account.profile.session.access;
    await account.stop();
    cloud = null;
    cloudMessage = '';
    try { ({rows, pair, device} = loadState()); } catch { rows = {}; blocked = true; }
    status('Somente neste aparelho');
    render();
    await cloudAPI.signOut(token).catch(() => {});
  }
}
