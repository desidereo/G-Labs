'use strict';

function describeAsset(a) {
  const band = a.cap >= 1e7 && a.cap <= 5e8;
  const turn = a.volume / a.cap * 100;
  const checks = [band, a.price <= 5, a.change >= 15, a.volume > a.cap * 0.02];
  return {...a, band, turn, checks, match: checks.every(Boolean)};
}

function filterAssets(rows, scope, term, sort) {
  const search = term.trim().toLowerCase();
  const value = a => sort === 'fall' ? -a.change : (a[sort] ?? -Infinity);
  return rows.filter(a => (scope === 'all' || a[scope]) &&
    (a.symbol + ' ' + a.name).toLowerCase().includes(search))
    .sort((a,b) => value(b) - value(a) || a.rank - b.rank);
}

if (typeof document !== 'undefined') {
  const $ = id => document.getElementById(id);
  const scopes = Array.from(document.querySelectorAll('[data-scope]'));
  const pageSize = 20;
  let data = [], scope = 'match', page = 0, first = true, openId = '', busy = false;
  let nextCheck = 0, timer, snapshot, lastServer = 0;
  const pct = n => n == null ? '—' : (n > 0 ? '+' : n < 0 ? '−' : '') +
    (Math.abs(n) > 0 && Math.abs(n) < 0.01 ? '<0.01' : Math.abs(n).toLocaleString('en-GB',{minimumFractionDigits:2,maximumFractionDigits:2})) + '%';
  const money = new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',notation:'compact',maximumFractionDigits:2});
  const price = v => v < 1e-8 ? '$' + v.toExponential(3) : '$' + v.toLocaleString('en-US', v < 1 ?
    {maximumSignificantDigits:5} : {minimumFractionDigits:2,maximumFractionDigits:4});
  const sign = v => v > 0 ? 'pos' : v < 0 ? 'neg' : '';
  const utc = t => new Date(1000*t).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'UTC'});
  const el = (tag,cl,txt) => {
    const e = document.createElement(tag); e.className = cl; e.textContent = txt; return e;
  };
  const field = (label,txt,cl='') => {
    const s = el('span',cl,txt); s.setAttribute('aria-label',label+' '+txt); return s;
  };
  function line(a) {
    const item = el('div','asset','');
    const btn = el('button','row',''); btn.type = 'button';
    const name = el('span','coin','');
    name.append(el('strong','',a.symbol),el('small','',a.name));
    const change = field('24h change',pct(a.change),'daily '+sign(a.change));
    const graph = el('span','move',''); graph.setAttribute('aria-hidden','true');
    graph.style.setProperty('--move',Math.min(50, Math.abs(a.change)*1.5)+'%');
    change.prepend(graph);
    btn.append(name,field('USD price',price(a.price)),change,
      field('7d change',pct(a.week),'week '+sign(a.week)),field('Market cap',money.format(a.cap),'cap'),
      field('Volume',money.format(a.volume),'volume'),field('Turnover',a.turn.toFixed(2)+'%','turn'),el('span','arrow',''));
    const more = el('div','more','');
    const id = 'checks-'+a.id;
    more.id = id; btn.setAttribute('aria-controls',id);
    const detail = el('p','',a.name+' · Rank '+a.rank+' · CoinLore ID '+a.id+' · '+a.checks.filter(Boolean).length+' of 4 filters met');
    more.append(detail);
    const list = el('ul','','');
    ['Cap $10M–$500M','Price up to $5','24h gain ≥ 15%','Turnover > 2%'].forEach((rule,i) => {
      const li = el('li',a.checks[i]?'pass':'miss',rule);
      const exact = [money.format(a.cap), price(a.price), pct(a.change),a.turn.toFixed(2)+'%'][i];
      li.append(el('strong','',(a.checks[i]?'✓ Met':'✕ Missed')+' · '+exact)); list.append(li);
    });
    more.append(list,el('small','','24h volume '+money.format(a.volume)+'  ·  7d change '+pct(a.week)+'  ·  Checks use unrounded data.'));
    function expand(on) { more.hidden = !on; btn.setAttribute('aria-expanded',String(on)); }
    expand(openId === a.id);
    btn.onclick = () => {
      const wasClosed = more.hidden;
      const prior = $('rows').querySelector('button[aria-expanded="true"]');
      if (prior) { prior.setAttribute('aria-expanded','false'); prior.nextElementSibling.hidden = true; }
      openId = wasClosed ? a.id : ''; expand(wasClosed);
    };
    item.append(btn,more); return item;
  }
  function draw(resetPage=true) {
    if (resetPage) { page=0; openId=''; }
    for (const b of scopes) b.setAttribute('aria-pressed',String(scope===b.dataset.scope));
    $('rules').textContent = scope==='all' ? 'All usable assets in this scan. Open a row to see which filters it meets.' :
      scope==='band' ? 'Assets with a market cap from $10 million to $500 million. Open a row to check the other filters.' :
      'Market cap $10M–$500M · Price up to $5 · 24h gain at least 15% · Turnover above 2%';
    const rows = filterAssets(data,scope,$('query').value,$('sort').value);
    page=Math.min(page,Math.max(0,Math.ceil(rows.length/pageSize)-1));
    const start = page*pageSize, end=Math.min(start+pageSize,rows.length);
    $('rows').replaceChildren(...rows.slice(start,end).map(line));
    $('empty').hidden=rows.length!==0;
    $('why').textContent=$('query').value.trim() ? 'No results in this view. Try All assets.' : 'No assets meet these filters in this scan.';
    $('prev').disabled = page===0; $('next').disabled = end===rows.length;
    $('range').textContent=rows.length ? (start+1)+'–'+end+' of '+rows.length+' assets' : '0 assets';
  }
  function render(d) {
    data = d.rows.map(describeAsset);
    const up = data.filter(a=>a.change>0).length, matches=data.filter(a=>a.match).length;
    const btc = data.find(a=>a.id==='90' && a.symbol==='BTC');
    $('scanned').textContent=data.length;
    $('rising').textContent=up+' / '+data.length;
    $('bar').firstElementChild.style.width=100*up/data.length+'%';
    $('bitcoin').textContent=btc ? pct(btc.change) : '—';
    $('bitcoin').className=btc ? sign(btc.change) : '';
    $('btcprice').textContent=btc ? price(btc.price) : 'BTC unavailable';
    $('matches').textContent=matches;
    $('subset').textContent=data.filter(a=>a.band).length+' in the cap range';
    $('timing').textContent='Source pages synced '+utc(d.oldest)+(d.oldest===d.newest?'':' – '+utc(d.newest))+' UTC.';
    if(first && !matches && !$('query').value && scope==='match') scope='band';
    first=false;
    $('board').hidden=false; $('loading').hidden=true;
    draw(false);
  }
  function note(message) { $('notice').textContent=message; $('notice').hidden=!message; }
  async function refresh() {
    if(busy || document.hidden) return;
    busy=true; clearTimeout(timer);
    const ctrl = new AbortController(), timeout=setTimeout(()=>ctrl.abort(),32000);
    let retry=60000, updating=false;
    try {
      const res=await fetch('crypto-snapshot.php',{cache:'no-store',signal:ctrl.signal});
      const d=await res.json();
      if(!Number.isFinite(d.server)||!Number.isFinite(d.next)) throw Error('missing clock');
      retry=Math.max(6000,Math.min(900000,1000*(d.next-d.server)+1000));
      updating=d.state==='updating';
      if(!res.ok || !Array.isArray(d.rows) || !d.rows.length || d.oldest<d.server-86400) throw Error('no usable scan');
      if(!snapshot || d.collected!==snapshot.collected) render(d);
      snapshot=d; lastServer=Date.now();
      if(d.state!=='ready'||d.oldest<d.server-3600) throw Error('stale scan');
      $('status').className='status good'; $('status').textContent='Scanned '+utc(d.collected)+' UTC'; note('');
    } catch {
      const saved=snapshot && Date.now()-lastServer+1000*(snapshot.server-snapshot.oldest)<86400000;
      $('status').className='status';
      $('status').textContent=saved ? 'Saved scan · '+utc(snapshot.collected)+' UTC' : updating ? 'Scan in progress' : 'Data unavailable';
      if(!saved) {
        snapshot=null; data=[]; $('board').hidden=true; $('loading').hidden=false;
        for(const k of ['scanned','matches','rising','bitcoin','btcprice','subset','timing']) $(k).textContent='—';
        $('bar').firstElementChild.style.width='0%';
        $('loading').textContent=updating?'Another visitor started a scan. Checking again shortly.':'No recent scan is available. This page will retry automatically.';
      }
      note(saved ? (updating?'Updating. ':'Refresh unavailable. ')+'Showing a previous scan. Prices may have changed. The scanner will retry automatically.' : '');
    } finally {
      clearTimeout(timeout); busy=false;nextCheck=Date.now()+retry;
      timer=setTimeout(refresh,retry);
    }
  }
  scopes.forEach(b=>b.onclick=()=>{scope=b.dataset.scope;draw();});
  $('sort').onchange=()=>draw(); $('query').oninput=()=>draw();
  $('reset').onclick=()=>{scope='all';$('query').value='';draw();$('query').focus();};
  function flip(delta){page+=delta;openId='';draw(false);document.querySelector('.results').scrollIntoView({block:'start'});}
  $('prev').onclick=()=>flip(-1); $('next').onclick=()=>flip(1);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden && Date.now()>=nextCheck)refresh();});
  window.addEventListener('pageshow',()=>{if(Date.now()>=nextCheck)refresh();});
  refresh();
}
