'use strict';

// ── Race results on the SD card ─────────────────────────────────────────
// race_NNN.csv as sdSaveRace() writes it: an optional "#FPVC5,key=value,..."
// line (start time and rules; older files have none), the header, then one
// row per pass. The list reads the newest few files; one race opens with
// its results and a lap-time graph; pilot stats read every file, only when
// asked (with an estimate of how long it takes).

var RES_PAGE = 10;           // summaries read automatically (newest first)
var resShown = RES_PAGE;
var resSel = null;           // file name of the race shown
var resView = 'table';       // 'table' | 'graph'
var resHidden = {};          // graph: slots switched off
var resFull = {};            // name -> parsed race (this page only)
var resMsPerFile = 0, resSamples = 0;   // measured time to read one file
var resBusy = false, resScanStop = false;

// race_012.csv, or race_012_20261108_1432.csv (the race's date and time).
var RES_NAME=/^race_(\d{1,4})(_\d{8}_\d{4})?\.csv$/;
function resNum(name){return parseInt(RES_NAME.exec(name)[1],10);}
// Newest first: by the date in the name (numbers restart at 000 after 999),
// else the file's time; files with neither come last, by number.
function resAge(f){
  var m=/_(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)\.csv$/.exec(f.name);
  if(m)return new Date(+m[1],+m[2]-1,+m[3],+m[4],+m[5]).getTime();
  return f.t?f.t*1000:0;
}
function resFiles(){
  return sdFileList.filter(f=>RES_NAME.test(f.name)).sort((a,b)=>
    (resAge(b)-resAge(a))||(resNum(b.name)-resNum(a.name)));
}
function resNo(name){return '#'+RES_NAME.exec(name)[1];}
function resKey(f){return 'res1:'+f.name+'|'+f.size+'|'+(f.t||0);}
function resGet(f){try{var v=localStorage.getItem(resKey(f));return v?JSON.parse(v):null;}catch(e){return null;}}
function resPut(f,s){try{localStorage.setItem(resKey(f),JSON.stringify(s));}catch(e){}}
// Drop summaries of files that are gone (deleted, rotated, card formatted).
function resPrune(){
  try{
    var keep={};sdFileList.forEach(f=>keep[resKey(f)]=1);
    for(var i=localStorage.length-1;i>=0;i--){var k=localStorage.key(i);if(k&&k.indexOf('res1:')===0&&!keep[k])localStorage.removeItem(k);}
  }catch(e){}
}

// ── Parse one file ──────────────────────────────────────────────────────
function parseRace(text,f){
  var meta={},rows=[];
  text.replace(/^\uFEFF/,'').split(/\r?\n/).forEach(line=>{
    if(!line.trim())return;
    if(line[0]==='#'){
      if(line.indexOf('#FPVC5')===0)line.split(',').slice(1).forEach(kv=>{var i=kv.indexOf('=');if(i>0)meta[kv.slice(0,i)]=kv.slice(i+1);});
      return;
    }
    var c=line.split(',');
    if(c[0]==='Slot'||c.length<5)return;
    rows.push({slot:+c[0],name:c[1],lap:+c[3],ms:+c[4]});
  });
  var holeshot=meta.mode?meta.mode==='holeshot':rows.some(r=>r.lap===0);
  var by={};
  rows.forEach(r=>{
    var p=by[r.slot]||(by[r.slot]={slot:r.slot,name:r.name,hs:0,laps:[]});
    if(holeshot&&r.lap===0)p.hs=r.ms;
    else p.laps.push(r.ms);
  });
  var rank=meta.rank!==undefined&&meta.rank!==''?+meta.rank:rankMode;
  var totalLaps=+(meta.laps||0);
  var pilots=Object.keys(by).map(k=>{
    var p=by[k],n=p.laps.length;
    p.count=n;
    p.best=n?Math.min.apply(null,p.laps):0;
    p.total=p.laps.reduce((a,b)=>a+b,0);
    p.done=totalLaps>0&&n>=totalLaps;
    return p;
  });
  var byLaps=(a,b)=>(b.count-a.count)||((a.count?a.total:0)-(b.count?b.total:0))||(a.slot-b.slot);
  if(rank===1)pilots.sort((a,b)=>((a.best?0:1)-(b.best?0:1))||(a.best-b.best)||byLaps(a,b));
  else pilots.sort(byLaps);
  var when=resWhen(meta.start,f&&f.t);
  return {name:f?f.name:'',start:meta.start||'',when:when.text,sortKey:when.key||(f&&f.t?f.t*1000:0),
    event:(meta.event||'').trim(),holeshot:holeshot,totalLaps:totalLaps,rank:rank,
    limit:+(meta.limit_s||0),lastLap:meta.lastlap!=='0',hasMeta:!!meta.v,pilots:pilots};
}
// "2026-11-08T14:32:05+09:00" -> "11/08 14:32" (as the timer's clock said).
// Older files: the file's time, if the card had a clock then.
function resWhen(start,t){
  var m=/^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)/.exec(start||'');
  if(m)return {text:m[2]+'/'+m[3]+' '+m[4]+':'+m[5],full:m[1]+'/'+m[2]+'/'+m[3]+' '+m[4]+':'+m[5],key:Date.parse(start)||0};
  if(t){var d=new Date(t*1000);var s=pad(d.getMonth()+1,2)+'/'+pad(d.getDate(),2)+' '+pad(d.getHours(),2)+':'+pad(d.getMinutes(),2);
    return {text:s+' 保存',full:d.getFullYear()+'/'+s+' 保存',key:t*1000};}
  return {text:'日時不明',full:'日時不明',key:0};
}
function resSummary(r){
  return {when:r.when,sortKey:r.sortKey,event:r.event,totalLaps:r.totalLaps,rank:r.rank,limit:r.limit,holeshot:r.holeshot,
    pilots:r.pilots.map(p=>({slot:p.slot,name:p.name,count:p.count,best:p.best,total:p.total}))};
}

async function resFetch(f){
  var t0=performance.now();
  var r=await fetch('/api/sd/file?path='+encodeURIComponent('/'+f.name));
  if(!r.ok)throw new Error('read');
  var text=await r.text();
  var dt=performance.now()-t0;
  resMsPerFile=(resMsPerFile*resSamples+dt)/(resSamples+1);
  resSamples=Math.min(resSamples+1,20);
  var race=parseRace(text,f);
  resFull[f.name]=race;
  resPut(f,resSummary(race));
  return race;
}

// ── List ────────────────────────────────────────────────────────────────
function renderResList(){
  var el=document.getElementById('resList');if(!el)return;
  var files=resFiles();
  var cnt=document.getElementById('resCount');if(cnt)cnt.textContent=files.length?files.length+' 件':'';
  if(!files.length){el.innerHTML='<p class="res-muted">保存されたレースはありません</p>';return;}
  var h='',missing=[];
  files.slice(0,resShown).forEach(f=>{
    var s=resGet(f);
    if(!s)missing.push(f);
    h+='<div class="res-item'+(f.name===resSel?' on':'')+'" onclick="openRace(\''+f.name+'\')">'
      +'<div class="no">'+resNo(f.name)+'</div><div class="mid">';
    if(s){
      var w=s.pilots[0]&&(s.pilots[0].count||s.pilots[0].best)?s.pilots[0]:null;
      var fast=s.pilots.reduce((m,p)=>p.best&&(!m||p.best<m)?p.best:m,0);
      h+='<div class="t">'+esc(s.when)+(w?'　🥇 '+esc(w.name):'')+'</div><div>'
        +(s.event?'<span class="res-chip">'+esc(s.event)+'</span>':'')
        +'<span class="res-chip">'+s.pilots.length+'人</span>'
        +'<span class="res-chip">'+(s.rank===2?'時間内 '+fmtSec(s.limit):s.totalLaps?s.totalLaps+'周':'周回無制限')+'</span>'
        +(fast?'<span class="res-chip">最速 '+(fast/1000).toFixed(2)+'</span>':'')+'</div>';
    }else h+='<div class="t res-muted">'+(raceRunning?'レース中は読み込みません':'読み込み中…')+'</div>';
    h+='</div><div class="res-muted">›</div></div>';
  });
  if(files.length>resShown)h+='<button class="btn-secondary" style="width:100%" onclick="resShown+='+RES_PAGE+';renderResList()">さらに '+Math.min(RES_PAGE,files.length-resShown)+' 件</button>';
  el.innerHTML=h;
  if(missing.length&&!raceRunning)resLoadList(missing);
}
async function resLoadList(files){
  if(resBusy)return;
  resBusy=true;
  try{for(var i=0;i<files.length;i++){if(raceRunning)break;try{await resFetch(files[i]);}catch(e){}}}
  finally{resBusy=false;}
  renderResList();
}

// ── One race ────────────────────────────────────────────────────────────
async function openRace(name){
  var f=sdFileList.find(x=>x.name===name);if(!f)return;
  if(raceRunning&&!resFull[name]){toast('レース中は読み込めません');return;}
  resSel=name;resHidden={};
  renderResList();
  var box=document.getElementById('resDetail');
  box.style.display='';
  if(!resFull[name]){
    box.innerHTML='<p class="res-muted">読み込み中…</p>';
    try{await resFetch(f);}catch(e){box.innerHTML='<p class="res-muted">⚠ 読み込めませんでした</p>';return;}
  }
  renderRace();
  box.scrollIntoView({behavior:'smooth',block:'start'});
}
function closeRace(){resSel=null;document.getElementById('resDetail').style.display='none';renderResList();}
function resSetView(v){resView=v;renderRace();}

function resName(p){return p.name==='---'?'Ch'+(p.slot+1):p.name;}
function resColor(p){return PCOLORS[p.slot%PCOLORS.length];}

function renderRace(){
  var r=resFull[resSel];var box=document.getElementById('resDetail');if(!r||!box)return;
  var rule=(r.rank===2?'制限時間 '+fmtSec(r.limit)+(r.lastLap?'・最終周あり':'・最終周なし'):r.totalLaps?'総周回数 '+r.totalLaps:'周回数 無制限')
    +' ・ '+RANK_RULES[r.rank]+(r.holeshot?' ・ ホールショットあり':'');
  var h='<div class="res-head"><b>'+resNo(r.name)+'　'+esc(resWhen(r.start,(sdFileList.find(x=>x.name===r.name)||{}).t).full)+'</b><span style="flex:1"></span>'
    +'<button class="btn-secondary res-btn" onclick="downloadSdFile(\'/'+r.name+'\')">⬇ CSV</button>'
    +'<button class="btn-secondary res-btn" onclick="closeRace()">✕</button></div>'
    +(r.event?'<div style="font-size:13px;margin-bottom:2px">'+esc(r.event)+'</div>':'')
    +'<div class="res-muted">'+esc(rule)+(r.hasMeta?'':' ・ 古い形式のファイル（日時・設定の記録なし）')+'</div>'
    +'<div class="res-seg"><button class="'+(resView==='table'?'on':'')+'" onclick="resSetView(\'table\')">結果</button>'
    +'<button class="'+(resView==='graph'?'on':'')+'" onclick="resSetView(\'graph\')">グラフ</button></div>';
  h+=resView==='graph'?resGraphHtml(r):resTableHtml(r);
  box.innerHTML=h;
}

function resTableHtml(r){
  var ps=r.pilots;
  if(!ps.length)return '<p class="res-muted">ラップがありません</p>';
  var lead=ps[0],keyBest=r.rank===1;
  var h='<div class="res-wrap"><table class="res-table"><tr><th>順位</th><th class="l">パイロット</th><th>周回</th><th>最速</th><th>トータル</th><th>差</th></tr>';
  ps.forEach((p,i)=>{
    var has=keyBest?p.best>0:p.count>0,gap='';
    if(i>0&&has){
      if(keyBest)gap='+'+((p.best-lead.best)/1000).toFixed(3);
      else if(p.count<lead.count)gap='-'+(lead.count-p.count)+'周';
      else gap='+'+((p.total-lead.total)/1000).toFixed(3);
    }
    h+='<tr class="'+(has&&i<3?'r'+(i+1):'')+'"><td class="pos">'+(has?i+1:'–')+'</td>'
      +'<td class="l"><span class="res-dot" style="background:'+resColor(p)+'"></span>'+esc(resName(p))+(p.done?' 🏁':'')+'</td>'
      +'<td>'+p.count+'</td><td class="'+(keyBest&&i===0&&has?'best':'')+'">'+(p.best?fmt(p.best):'—')+'</td>'
      +'<td>'+(p.count?fmt(p.total):'—')+'</td><td class="res-muted">'+gap+'</td></tr>';
  });
  h+='</table></div><div class="res-head" style="margin:14px 0 6px"><b>ラップ</b><span class="res-muted">緑は各パイロットの最速</span></div>';
  // Laps: one column per pilot, in slot order.
  var cols=ps.slice().sort((a,b)=>a.slot-b.slot);
  var n=Math.max.apply(null,cols.map(p=>p.count));
  h+='<div class="res-wrap"><table class="res-table"><tr><th>周</th>'+cols.map(p=>'<th><span class="res-dot" style="background:'+resColor(p)+'"></span>'+esc(resName(p))+'</th>').join('')+'</tr>';
  if(r.holeshot)h+='<tr><td class="res-muted">HS</td>'+cols.map(p=>'<td class="res-muted">'+(p.hs?(p.hs/1000).toFixed(2):'—')+'</td>').join('')+'</tr>';
  for(var i=0;i<n;i++){
    h+='<tr><td>'+(i+1)+'</td>'+cols.map(p=>{var v=p.laps[i];return '<td class="'+(v&&v===p.best?'best':'')+'">'+(v?(v/1000).toFixed(2):'—')+'</td>';}).join('')+'</tr>';
  }
  return h+'</table></div>';
}

// ── Graph ───────────────────────────────────────────────────────────────
function resToggle(slot){resHidden[slot]=!resHidden[slot];renderRace();}
function resGraphHtml(r){
  var ps=r.pilots.filter(p=>p.count).sort((a,b)=>a.slot-b.slot);
  if(!ps.length)return '<p class="res-muted">ラップがありません</p>';
  var shown=ps.filter(p=>!resHidden[p.slot]);
  var series=shown.map(p=>({color:resColor(p),name:resName(p),pts:p.laps.map((v,i)=>[i+1,v])}));
  var best=0,bestAt=null;
  shown.forEach(p=>p.laps.forEach((v,i)=>{if(v&&(!best||v<best)){best=v;bestAt=[i+1,v,resColor(p)];}}));
  var h=resChartSvg(series,{xLabel:x=>x+'周',mark:bestAt,markText:best?'最速 '+(best/1000).toFixed(2):''});
  var same=resOverlaps(series);
  if(same.length)h+='<p class="res-muted" style="text-align:center">線が重なっています：'
    +same.map(g=>g.map(esc).join(' と ')).join('、')+'（同じタイムで記録されています）</p>';
  // Pilots with laps only (a holeshot alone draws no line).
  h+='<div class="res-legend">'+ps.map(p=>'<button class="'+(resHidden[p.slot]?'off':'')+'" onclick="resToggle('+p.slot+')"><span class="res-dot" style="background:'+resColor(p)+'"></span>'+esc(resName(p))+'</button>').join('')+'</div>';
  // Consistency: mean lap and standard deviation (laps from 1).
  var stats=ps.map(p=>{
    var m=p.total/p.count,sd=Math.sqrt(p.laps.reduce((a,v)=>a+(v-m)*(v-m),0)/p.count);
    return {p:p,mean:m,sd:sd};
  });
  // Spread needs two laps or more.
  var multi=stats.filter(s=>s.p.count>1);
  var maxSd=Math.max.apply(null,multi.map(s=>s.sd).concat([0]))||1,minSd=Math.min.apply(null,multi.map(s=>s.sd));
  h+='<div class="res-head" style="margin:6px 0"><b>安定度</b><span class="res-muted">ラップのばらつき（小さいほど安定）</span></div>'
    +'<table class="res-table"><tr><th class="l">パイロット</th><th>平均</th><th>ばらつき</th><th style="width:30%"></th></tr>';
  stats.forEach(s=>{
    var w=Math.max(4,Math.round(s.sd/maxSd*100));
    h+='<tr><td class="l"><span class="res-dot" style="background:'+resColor(s.p)+'"></span>'+esc(resName(s.p))+'</td>'
      +'<td>'+(s.mean/1000).toFixed(2)+'</td><td>'+(s.p.count>1?'±'+(s.sd/1000).toFixed(2):'—')+'</td>'
      +'<td>'+(s.p.count>1?'<div class="res-bar" style="width:'+w+'%;'+(s.sd===minSd?'background:var(--ok)':'')+'"></div>':'')+'</td></tr>';
  });
  return h+'</table>';
}

// Series whose laps are (almost) the same: two pilots on one channel, or
// one quad seen by two slots, give identical lines that hide each other.
// Two series overlap when every lap they share is within 1 % (and they
// share at least two). Returns groups of pilot names.
function resSame(a,b){
  var n=Math.min(a.pts.length,b.pts.length);
  if(n<2)return false;
  for(var i=0;i<n;i++)if(Math.abs(a.pts[i][1]-b.pts[i][1])>Math.max(a.pts[i][1],b.pts[i][1])*0.01)return false;
  return true;
}
function resOverlaps(series){
  var groups=[],seen={};
  series.forEach((a,i)=>{
    if(seen[i])return;
    var g=[a.name];
    for(var j=i+1;j<series.length;j++)if(!seen[j]&&resSame(a,series[j])){g.push(series[j].name);seen[j]=1;}
    if(g.length>1)groups.push(g);
  });
  return groups;
}

// Width of the cards on the SD tab (the chart's drawing width).
function resChartWidth(){
  var pane=document.getElementById('pane-sd');
  var w=pane&&pane.clientWidth?pane.clientWidth-34:340;
  return Math.max(300,Math.min(1400,Math.round(w)));
}
// Redraw open charts when the window changes size (turning a phone, resizing).
var resResizeH=null,resPilotSel=null;
window.addEventListener('resize',()=>{
  clearTimeout(resResizeH);
  resResizeH=setTimeout(()=>{
    if(resSel&&resView==='graph')renderRace();
    var pb=document.getElementById('resPilots');
    if(pb&&pb.style.display!=='none'&&resPilotSel!==null)renderPilots(resPilotSel);
  },250);
});

// Line chart: series [{color, pts:[[x, ms], ...]}]. A lap far slower than
// the rest (a crash) would squash every other line, so the top of the
// scale stops at 1.6x the median and slower points sit on the top edge.
function resChartSvg(series,o){
  // Drawn for the width it gets, so text stays small on a PC: a phone keeps
  // the 2:1 shape, a wide screen gets a wide chart of fixed height.
  var W=resChartWidth(),H=W>520?230:170,L=38,R=10,T=12,B=26;
  var all=[];series.forEach(s=>s.pts.forEach(p=>all.push(p[1])));
  if(!all.length)return '<p class="res-muted">表示するパイロットを選んでください</p>';
  var sorted=all.slice().sort((a,b)=>a-b),med=sorted[Math.floor(sorted.length/2)];
  var lo=sorted[0],hi=o.noClip?sorted[sorted.length-1]:Math.min(sorted[sorted.length-1],med*1.6);
  var span=o.minSpan||200;
  if(hi-lo<span){hi+=span/2;lo-=span/2;}
  // Whole numbers (laps): one below and above, an even span, so the three
  // grid lines fall on whole numbers.
  if(o.intAxis){lo=Math.max(0,sorted[0]-1);hi=sorted[sorted.length-1]+1;if((hi-lo)%2)hi++;}
  else{var pad_=(hi-lo)*0.08;lo-=pad_;hi+=pad_;}
  if(lo<0){hi-=lo;lo=0;}   // laps and times are never below 0 (the axis would read e.g. "-0.5s")
  var xs=[];series.forEach(s=>s.pts.forEach(p=>xs.push(p[0])));
  var x0=Math.min.apply(null,xs),x1=Math.max.apply(null,xs);if(x1===x0)x1=x0+1;
  var X=x=>L+(x-x0)/(x1-x0)*(W-L-R),Y=v=>T+(1-(Math.min(v,hi)-lo)/(hi-lo))*(H-T-B);
  var g='<svg viewBox="0 0 '+W+' '+H+'" width="100%" style="display:block">';
  for(var k=0;k<=2;k++){var v=lo+(hi-lo)*k/2,y=Y(v);
    g+='<line x1="'+L+'" x2="'+(W-R)+'" y1="'+y+'" y2="'+y+'" style="stroke:var(--bd)" stroke-dasharray="3 3"/>'
      +'<text x="2" y="'+(y+4)+'" style="fill:var(--muted)" font-size="10">'+(o.yLabel?o.yLabel(v):(v/1000).toFixed(1))+'</text>';}
  var step=Math.max(1,Math.ceil((x1-x0+1)/8));
  for(var x=x0;x<=x1;x+=step)g+='<text x="'+X(x)+'" y="'+(H-8)+'" style="fill:var(--muted)" font-size="10" text-anchor="middle">'+o.xLabel(x)+'</text>';
  // A line that a later one covers is drawn wider, so both show (nested).
  series.forEach((s,i)=>{
    var under=0;
    for(var j=i+1;j<series.length;j++)if(resSame(s,series[j]))under++;
    var pts=s.pts.map(p=>X(p[0]).toFixed(1)+','+Y(p[1]).toFixed(1)).join(' ');
    if(s.pts.length>1)g+='<polyline style="fill:none;stroke:'+s.color+'" stroke-width="'+(2.5+under*3.5)+'" stroke-linejoin="round" stroke-linecap="round" points="'+pts+'"/>';
    // A single lap has no line: draw its point larger so it still shows.
    var r0=(s.pts.length>1?2.5:4.5)+under*2;
    s.pts.forEach(p=>{g+='<circle cx="'+X(p[0]).toFixed(1)+'" cy="'+Y(p[1]).toFixed(1)+'" r="'+(p[1]>hi?4:r0)+'" style="fill:'+s.color+'"/>';});
  });
  if(o.mark){var mx=X(o.mark[0]),my=Y(o.mark[1]);
    g+='<circle cx="'+mx+'" cy="'+my+'" r="5" style="fill:'+o.mark[2]+';stroke:#fff" stroke-width="1.5"/>'
      +'<text x="'+Math.min(mx+7,W-70)+'" y="'+Math.min(my+14,H-B)+'" style="fill:var(--tx)" font-size="10">'+o.markText+'</text>';}
  return g+'</svg>';
}

// ── Pilot stats (every file) ────────────────────────────────────────────
function resEstimate(n){
  var per=resSamples?resMsPerFile:300;   // before any read: a guess
  var s=Math.max(1,Math.round(n*per/1000));
  return (s<60?'約 '+s+' 秒':'約 '+Math.floor(s/60)+' 分 '+(s%60)+' 秒')+(resSamples?'':'（目安）');
}
function openPilotScan(){
  if(raceRunning){toast('レース中は使えません');return;}
  var files=resFiles();
  if(!files.length){toast('保存されたレースがありません');return;}
  var todo=files.filter(f=>!resGet(f)).length;
  var t='レース結果 <b>'+files.length+' 件</b>を読み込みます。';
  if(todo)t+='<br>新しく読むファイル：'+todo+' 件（読み込み済み '+(files.length-todo)+' 件）<br>かかる時間：<b>'+resEstimate(todo)+'</b>';
  else t+='<br>すべて読み込み済みなので、すぐに表示できます。';
  document.getElementById('pilotScanWhat').innerHTML=t;
  document.getElementById('pilotScanModal').style.display='flex';
}
function closePilotScan(){document.getElementById('pilotScanModal').style.display='none';}
async function startPilotScan(){
  closePilotScan();
  var box=document.getElementById('resPilots');box.style.display='';
  var files=resFiles(),todo=files.filter(f=>!resGet(f));
  if(todo.length){
    if(resBusy){toast('読み込み中です。少し待ってからもう一度押してください');return;}
    resBusy=true;resScanStop=false;
    try{
      for(var i=0;i<todo.length;i++){
        if(resScanStop||raceRunning)break;
        box.innerHTML='<div class="res-head"><b>👤 パイロット別</b><span class="res-muted">読み込み中 '+i+' / '+todo.length
          +'（残り '+resEstimate(todo.length-i)+'）</span><span style="flex:1"></span>'
          +'<button class="btn-secondary res-btn" onclick="resScanStop=true">中止</button></div>';
        try{await resFetch(todo[i]);}catch(e){}
      }
    }finally{resBusy=false;}
    renderResList();
  }
  renderPilots(null);
  box.scrollIntoView({behavior:'smooth',block:'start'});
}
// The day a race was flown, "2026/11/08" (the timer's clock, else the
// file's time); '' when it isn't known.
function resDay(s){
  if(!s.sortKey)return '';
  var d=new Date(s.sortKey);
  return d.getFullYear()+'/'+pad(d.getMonth()+1,2)+'/'+pad(d.getDate(),2);
}
var resPilotDay='';   // '' every day, else one day (resDay); '?' races with no date
var resTrend='best';   // the trend shown: 'best' lap, 'count' (laps) or 'total' (time)
function resSetTrend(t){resTrend=t;renderPilots(resPilotSel);}
// Per pilot over the races read (one day, or all): races, wins, laps and
// flying time in all, the average lap, and the best lap.
function resPilotStats(day){
  var map={};
  resFiles().forEach(f=>{
    var s=resGet(f);if(!s)return;
    if(day&&(resDay(s)||'?')!==day)return;
    var lead=s.pilots[0];
    s.pilots.forEach((p,i)=>{
      if(p.name==='---')return;
      var m=map[p.name]||(map[p.name]={name:p.name,slot:p.slot,races:0,wins:0,laps:0,total:0,best:0,bestRace:'',hist:[]});
      m.races++;
      if(i===0&&(lead.count||lead.best))m.wins++;
      m.laps+=p.count||0;
      m.total+=p.total||0;
      if(p.best&&(!m.best||p.best<m.best)){m.best=p.best;m.bestRace=resNo(f.name);}
      m.hist.push({key:s.sortKey||resNum(f.name),no:resNo(f.name),best:p.best||0,count:p.count||0,total:p.total||0});
    });
  });
  return Object.keys(map).map(k=>map[k]).sort((a,b)=>((a.best?0:1)-(b.best?0:1))||(a.best-b.best));
}
// The days with races read, newest first: [{day, races}].
function resPilotDays(){
  var n={};
  resFiles().forEach(f=>{var s=resGet(f);if(!s)return;var d=resDay(s)||'?';n[d]=(n[d]||0)+1;});
  return Object.keys(n).sort((a,b)=>a==='?'?1:b==='?'?-1:(a<b?1:a>b?-1:0)).map(d=>({day:d,races:n[d]}));
}
// Flying time: 1:23:45 / 12:34.5 / 45.6 s.
function fmtDur(ms){
  if(!ms)return '—';
  var t=Math.round(ms/100)/10,h=Math.floor(t/3600),m=Math.floor(t%3600/60),sec=t%60;
  if(h)return h+':'+pad(m,2)+':'+pad(Math.floor(sec),2);
  if(m)return m+':'+(sec<10?'0':'')+sec.toFixed(1);
  return sec.toFixed(1)+' 秒';
}
var RES_SELECT_CSS='flex:1;background:var(--sf2);border:1px solid var(--bd);color:var(--tx);border-radius:6px;padding:6px 8px;font-size:13px';
// The trends a pilot's races can show (per race, oldest to newest).
var RES_TRENDS={
  best :{title:'最速ラップ',key:'best',axis:v=>(v/1000).toFixed(1),minSpan:200,
         diff:(a,b)=>{var d=(a-b)/1000;return ' '+Math.abs(d).toFixed(2)+' 秒'+(d>=0?'速くなりました':'遅くなりました');}},
  count:{title:'周回数',key:'count',axis:v=>String(Math.round(v)),minSpan:2,noClip:true,intAxis:true,
         diff:(a,b)=>b===a?' 同じ周回数です':' '+Math.abs(b-a)+' 周'+(b>a?'増えました':'減りました')},
  total:{title:'トータルタイム',key:'total',axis:v=>fmtDur(v).replace(' 秒','s'),minSpan:2000,noClip:true,
         diff:(a,b)=>b===a?' 同じトータルタイムです':' '+fmtDur(Math.abs(b-a))+(b>a?' 長くなりました':' 短くなりました')}
};
function resPilotSetDay(d){resPilotDay=d;renderPilots(null);}
function renderPilots(sel){   // sel: row index of the pilot whose trend is shown
  resPilotSel=sel;
  var box=document.getElementById('resPilots');
  var all=resFiles(),read=all.filter(f=>resGet(f)).length;
  var days=resPilotDays();
  if(resPilotDay&&!days.some(d=>d.day===resPilotDay))resPilotDay='';
  var st=resPilotStats(resPilotDay);
  var h='<div class="res-head"><b>👤 パイロット別</b><span class="res-muted">'+read+' / '+all.length+' 件から集計</span><span style="flex:1"></span>'
    +'<button class="btn-secondary res-btn" onclick="document.getElementById(\'resPilots\').style.display=\'none\'">✕</button></div>';
  // Every day, or one day.
  h+='<div class="config-row" style="margin-bottom:10px"><label>期間</label>'
    +'<select id="resDaySelect" onchange="resPilotSetDay(this.value)" style="'+RES_SELECT_CSS+'">'
    +'<option value="">すべての日（'+days.reduce((a,d)=>a+d.races,0)+' レース）</option>'
    +days.map(d=>'<option value="'+d.day+'"'+(d.day===resPilotDay?' selected':'')+'>'+(d.day==='?'?'日時不明':d.day)+'（'+d.races+' レース）</option>').join('')
    +'</select></div>';
  if(!st.length){box.innerHTML=h+'<p class="res-muted">記録がありません</p>';return;}
  h+='<div class="res-wrap"><table class="res-table res-nowrap"><tr><th class="l">パイロット</th><th>出走</th><th>1位</th><th>周回</th><th>飛行時間</th><th>平均ラップ</th><th>自己ベスト</th><th>レース</th></tr>';
  var tl=0,tt=0;
  st.forEach((m,i)=>{
    tl+=m.laps;tt+=m.total;
    h+='<tr style="cursor:pointer'+(sel===i?';background:var(--sf2)':'')+'" onclick="renderPilots('+i+')">'
      +'<td class="l"><span class="res-dot" style="background:'+PCOLORS[m.slot%PCOLORS.length]+'"></span>'+esc(m.name)+'</td>'
      +'<td>'+m.races+'</td><td>'+m.wins+'</td><td>'+m.laps+'</td><td>'+fmtDur(m.total)+'</td>'
      +'<td>'+(m.laps?fmt(Math.round(m.total/m.laps)):'—')+'</td>'
      +'<td class="'+(i===0&&m.best?'best':'')+'">'+(m.best?fmt(m.best):'—')+'</td><td class="res-muted">'+m.bestRace+'</td></tr>';
  });
  h+='<tr style="font-weight:700"><td class="l">合計</td><td></td><td></td><td>'+tl+'</td><td>'+fmtDur(tt)+'</td><td></td><td></td><td></td></tr>';
  h+='</table></div><p class="res-muted" style="margin-top:6px">周回・飛行時間はレースで数えたラップの合計です（ホールショットは含みません）。パイロットをタップすると、最速ラップ・周回数・トータルタイムの推移を表示します</p>';
  var m=sel!==null?st[sel]:null;
  if(m&&m.hist.length){
    var T=RES_TRENDS[resTrend]||RES_TRENDS.best;
    var hist=m.hist.slice().sort((a,b)=>a.key-b.key).filter(x=>x[T.key]>0);
    h+='<div class="res-head" style="margin:14px 0 6px"><b>'+esc(m.name)+'：'+T.title+'の推移</b></div>'
      +'<div class="config-row" style="margin-bottom:8px"><label>推移</label>'
      +'<select id="resTrendSelect" onchange="resSetTrend(this.value)" style="'+RES_SELECT_CSS+'">'
      +Object.keys(RES_TRENDS).map(k=>'<option value="'+k+'"'+(k===resTrend?' selected':'')+'>'+RES_TRENDS[k].title+'</option>').join('')
      +'</select></div>';
    if(!hist.length)h+='<p class="res-muted">記録がありません</p>';
    else{
      h+=resChartSvg([{color:PCOLORS[m.slot%PCOLORS.length],pts:hist.map((x,i)=>[i+1,x[T.key]])}],
        {xLabel:x=>hist[x-1]?hist[x-1].no:'',mark:null,yLabel:T.axis,minSpan:T.minSpan,noClip:T.noClip,intAxis:T.intAxis});
      if(hist.length>1)h+='<p class="res-muted">'+hist.length+' レースで'+T.diff(hist[0][T.key],hist[hist.length-1][T.key])+'（最初と最新の比較）</p>';
    }
  }
  box.innerHTML=h;
}

// ── Format (delete every file) ──────────────────────────────────────────
function openSdErase(){
  if(!sdPresent){toast('SDカードがありません');return;}
  if(raceRunning){toast('レース中はフォーマットできません');return;}
  var pw=document.getElementById('sdErasePw'),err=document.getElementById('sdEraseErr');
  pw.value='';err.style.display='none';
  document.getElementById('sdEraseModal').style.display='flex';
  setTimeout(()=>pw.focus(),50);
}
function closeSdErase(){
  var pw=document.getElementById('sdErasePw');if(pw){pw.blur();pw.value='';}
  document.getElementById('sdEraseModal').style.display='none';
}
async function confirmSdErase(){
  var pw=document.getElementById('sdErasePw'),err=document.getElementById('sdEraseErr');
  var say=t=>{err.textContent=t;err.style.display='block';};
  try{
    var r=await fetch('/api/sd/erase',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:pw.value})});
    var j={};try{j=await r.json();}catch(e){}
    if(r.status===401){say('パスワードが違います');return;}
    if(r.status===409&&j.reason==='busy'){say('フォーマット中です。終わるまでお待ちください');return;}
    if(r.status===409){say('レース中、またはクリアしていないラップがあります。クリアしてからもう一度行ってください');return;}
    if(!j.ok){say('フォーマットできませんでした（SDカードを確認してください）');return;}
    closeSdErase();
    // The timer deletes the files in the background and says when done
    // (onSdErased, from the WebSocket): a full card takes a while.
    toast('🧹 SDカードをフォーマットしています…（終わるとお知らせします）',8000);
  }catch(e){say('接続エラー');}
}
function onSdErased(d){
  if(!d.ok){toast('⚠ フォーマットできませんでした（SDカードを確認してください）',8000);return;}
  toast('🧹 SDカードをフォーマットしました（'+d.removed+' 件削除）',6000);
  resFull={};resSel=null;
  var a=document.getElementById('resDetail'),b=document.getElementById('resPilots');
  if(a)a.style.display='none';if(b)b.style.display='none';
  if(typeof refreshSdFiles==='function')refreshSdFiles();
}
