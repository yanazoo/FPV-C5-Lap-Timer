'use strict';

var timerEl=document.getElementById('timer');

// The race clock runs on the timer's own clock (millis()), not on when a
// browser happened to receive race_start: every browser shows the same
// time, whatever its network delay. srvOff = timer ms - performance.now(),
// from the timestamps in the 10 Hz telemetry; the largest value seen is the
// one with the least delay. It drifts down slowly (clocks differ by up to
// ~0.05 %) so a better sample can take over.
var srvOff=null,srvOffAt=0,raceStartSrv=0;
// A sample far below the estimate means the timer's clock started again
// (the timer restarted while this page stayed open): start over from it,
// or every race clock would run ahead by the old uptime.
function noteServerTime(ts){
  if(!ts)return;
  var now=performance.now(),s=ts-now;
  if(srvOff!==null&&s<srvOff-2000)srvOff=null;
  if(srvOff===null||s>srvOff-(now-srvOffAt)*0.0005)srvOff=s;
  else srvOff-=(now-srvOffAt)*0.0005;
  srvOffAt=now;
}
function serverNow(){return performance.now()+(srvOff||0);}
function raceElapsedMs(){return timerH?serverNow()-raceStartSrv:timerFrozenMs;}
// What the big race clock shows for a race time: in a timed race (laps
// within a time limit) the time left, then the time over the limit as
// -mm:ss.cc in red; otherwise the time so far.
function raceClockText(el){
  if(rankMode!==2){timerEl.classList.remove('timeup');return fmtTimer(el);}
  var left=timeLimitSec*1000-el;
  timerEl.classList.toggle('timeup',left<=0&&el>0);
  if(left>=0)return fmtTimer(Math.ceil(left/10)*10);
  return '-'+fmtTimer(Math.floor(-left/10)*10);
}
// Timed race callouts on every browser, from the shared race clock: "残り
// 30秒", "残り20秒", then 10, 9 ... 1 each second, and a fanfare at 0. Only
// what is crossed while this browser's clock runs (opening or resuming
// mid-race doesn't replay the earlier ones).
var calloutPrevLeft=null;
function timedCallouts(el){
  if(rankMode!==2){calloutPrevLeft=null;return;}
  var left=timeLimitSec*1000-el,prev=calloutPrevLeft;
  calloutPrevLeft=left;
  if(prev===null||left>=prev)return;
  var crossed=t=>prev>t&&left<=t;
  if(crossed(0)){ensureAudio();sfx.fanfare();return;}
  for(var n=10;n>=1;n--)if(crossed(n*1000)){sayNow(String(n));return;}
  if(crossed(20000)){sayNow('残り20秒');return;}
  if(crossed(30000)&&timeLimitSec>30){sayNow('残り30秒');return;}
}
function runTimer(){
  if(countdownH){clearInterval(countdownH);countdownH=null;}
  timerEl.classList.add('running');
  if(timerH)clearInterval(timerH);
  calloutPrevLeft=null;
  var tick=()=>{
    var el=Math.max(0,serverNow()-raceStartSrv);
    timerEl.textContent=raceClockText(el);
    timedCallouts(el);
  };
  timerH=setInterval(tick,50);tick();
}
// startSrv: the race start on the timer's clock (race_start ts).
function startTimer(startSrv){
  timerFrozenMs=0;
  raceStartSrv=startSrv!==undefined&&srvOff!==null?startSrv:serverNow();
  runTimer();
}
// startSrv: race_resume's / init's raceStartMs (already moved past pauses).
function resumeTimer(startSrv){
  raceStartSrv=startSrv!==undefined&&srvOff!==null?startSrv:serverNow()-timerFrozenMs;
  runTimer();
}
// elapsed: race time at the stop, from the timer (race_stop elapsed).
function stopTimer(elapsed){
  if(timerH){timerFrozenMs=elapsed!==undefined?elapsed:serverNow()-raceStartSrv;clearInterval(timerH);timerH=null;}
  else if(elapsed!==undefined)timerFrozenMs=elapsed;
  timerEl.textContent=raceClockText(timerFrozenMs);
  timerEl.classList.remove('running');
}

function applyActiveToSlots(){
  for(var s=0;s<N;s++){
    var ri=activeSlotsLocal[s];
    var r=rosterById[ri];
    slots[s].rosterIdx=ri;
    if(r)slots[s].gone=false;
    slots[s].name=r?r.name:'---';
    slots[s].yomi=r?r.yomi:'';
    slots[s].freq=r?r.freq:0;
    slots[s].enterRssi=r?r.enter:DEF_ENTER;
    slots[s].exitRssi =r?r.exit :DEF_EXIT;
  }
}

// A channel is shown on the race tab only when a pilot with a VTX frequency
// is assigned to it.
// A pilot on the slot, or (auto in races) one who left it with laps there.
function slotInUse(p){return (p.rosterIdx>=0&&p.freq>0)||!!p.gone;}

// What the cards are built from: the same, no need to build them again.
var raceKey='',calibKey='';
function slotsKey(){return JSON.stringify(slots.map(p=>[p.rosterIdx,p.name,p.freq,!!p.gone]));}
function buildRaceCards(){
  raceKey=slotsKey();
  var g=document.getElementById('pilotGrid');g.innerHTML='';
  var shown=0;
  slots.forEach(p=>{
    if(!slotInUse(p)){p.el=null;return;}
    shown++;
    var d=document.createElement('div');
    d.id='rc-'+p.id;d.className='pilot-race-card';
    d.innerHTML=
      '<div class="pilot-card-header '+PCLS[p.id]+'">'
        +'<span class="p-name" id="rcName'+p.id+'">'+esc(p.name==='---'?'Ch'+(p.id+1):p.name)+'</span>'
        +'<span class="p-freq" id="rcFreq'+p.id+'">'+(p.freq?esc(freqLabel(p.freq)):'')+'</span>'
        +'<span class="out-badge'+(p.gone?' on':'')+'" id="rcOut'+p.id+'" title="送信機のリンクが切れたのでチャンネルから外れました（ラップは残ります）">📴 離脱</span>'
        +'<span class="crossing-badge" id="rcBadge'+p.id+'">CROSSING</span>'
        +'<span class="p-lapcount" id="rcLaps'+p.id+'"></span>'
      +'</div>'
      +'<div class="rssi-mini-bar">'
        +'<div class="rssi-mini-track"><div class="rssi-mini-fill '+PCLS[p.id]+'-fill" id="rssiBar'+p.id+'"></div></div>'
        +'<span class="rssi-mini-val" id="rssiVal'+p.id+'">---</span>'
        +'<button class="rr-btn" onclick="openRssiRec('+p.id+')" title="このレースの RSSI の記録を見て、入・出を合わせてラップを数え直します（管理者）">RSSI</button>'
      +'</div>'
      +'<div class="pilot-best-row">'
        +'<span class="best-label">BEST</span>'
        +'<span class="pilot-best" id="rcBest'+p.id+'">--:--.---</span>'
        +(p.gone?'':'<button class="lap-btn" id="rcLapBtn'+p.id+'" onclick="manualLap('+p.id+',this)" title="この時点でラップを記録します（管理者・レース中）">+LAP</button>')

      +'</div>'
      +'<div class="lap-table-wrap" onscroll="lapScroll(this,'+p.id+')">'
        +'<table class="lapTable"><thead><tr><th>周</th><th>タイム</th><th>累計</th></tr></thead>'
        +'<tbody id="lapBody'+p.id+'"></tbody></table>'
      +'</div>';
    g.appendChild(d);
    // Cache DOM refs once so the hot RSSI path avoids repeated getElementById
    p.el={
      card : d,
      name : document.getElementById('rcName'+p.id),
      laps : document.getElementById('rcLaps'+p.id),
      bar  : document.getElementById('rssiBar'+p.id),
      val  : document.getElementById('rssiVal'+p.id),
      best : document.getElementById('rcBest'+p.id),
      badge: document.getElementById('rcBadge'+p.id),
      body : document.getElementById('lapBody'+p.id)
    };
  });
  // Wide windows: the cards share the width (CSS --n; one pilot gets half).
  g.style.setProperty('--n',Math.max(2,shown));
  var none=document.getElementById('noPilotsMsg');
  if(none)none.style.display=shown?'none':'block';
  // Rebuilding the cards (another browser assigned pilots) keeps the laps.
  slots.forEach(p=>renderLapRows(p));
  renderRanking();
  setBtns(raceRunning);   // the new cards' lap buttons
}

function updateRaceCard(p){
  var e=p.el;if(!e)return;
  var nm=p.name==='---'?'Ch'+(p.id+1):p.name;
  if(e._name!==nm){e.name.textContent=nm;e._name=nm;}
  var _lbl=lapMode==='immediate'?(p.lapCount?p.lapCount+'周':''):(p.lapCount===1?'HS':p.lapCount?(p.lapCount-1)+'周':'');
  if(e._lbl!==_lbl){e.laps.textContent=_lbl;e._lbl=_lbl;}
  var _w=(p.rssiSignal?rssiPct(p.rssi):0);
  if(e._w!==_w){e.bar.style.width=_w+'%';e._w=_w;}
  var _val=p.rssiSignal?String(p.rssi):'---';
  if(e._val!==_val){e.val.textContent=_val;e._val=_val;}
  var _best=fmt(p.bestLapMs);
  if(e._best!==_best){e.best.textContent=_best;e._best=_best;}
  if(e._cross!==p.crossing){
    if(p.crossing){e.badge.style.display='inline-block';e.badge.style.color=PCOLORS[p.id];}
    else{e.badge.style.display='none';}
    e._cross=p.crossing;
  }
}

function lapRowEl(r,isBest,idx){
  var tr=document.createElement('tr');
  if(isBest)tr.className='best-row';
  tr.dataset.idx=idx;
  if(isAuthed)tr.classList.add('deletable');
  tr.innerHTML='<td>'+r.label+'</td><td class="lap-time">'+fmt(r.lapMs)+'</td><td>'+fmt(r.cum)+'</td>';
  return tr;
}
// A card's lap list holds the newest rows; older ones come in as it is
// scrolled down. With all of a long session's (up to 4000), every number that
// changed on the screen cost a layout of them all: 3 frames a second on a
// tablet.
var LAP_ROWS=60;
function lapRowsAdd(p,tbody,n){
  var last=tbody.lastChild,i=last?+last.dataset.idx-1:p.rows.length-1,best=p.rows.length-1;
  while(best>=0&&!(p.rows[best].lapMs>0&&p.rows[best].lapMs===p.bestLapMs&&p.rows[best].label!=='HS'))best--;
  for(;n>0&&i>=0;n--,i--)tbody.appendChild(lapRowEl(p.rows[i],i===best,i));
}
function lapScroll(w,s){
  var b=slots[s].el&&slots[s].el.body;
  if(b&&w.scrollTop+w.clientHeight>w.scrollHeight-200)lapRowsAdd(slots[s],b,LAP_ROWS);
}
// Redraw a card's lap table from the slot's lap history (p.rows).
function renderLapRows(p){
  var e=p.el,tbody=e?e.body:document.getElementById('lapBody'+p.id);
  if(!tbody)return;
  var n=Math.max(LAP_ROWS,tbody.childElementCount);   // scrolled down: stay there
  tbody.innerHTML='';
  lapRowsAdd(p,tbody,n);
}
function addLapRow(p, lapMs, cumMs, quiet){
  var r={label:lapMode==='immediate'?p.lapCount:(p.lapCount===1?'HS':(p.lapCount-1)),lapMs:lapMs,cum:cumMs};
  p.rows.push(r);
  var e=p.el,tbody=e?e.body:document.getElementById('lapBody'+p.id);
  if(!tbody)return;   // channel not shown on the race tab
  var isBest=(p.bestLapMs===lapMs&&lapMs>0);
  if(isBest)tbody.querySelectorAll('tr.best-row').forEach(r=>r.classList.remove('best-row'));
  // One in, one out, unless someone is looking through the older ones.
  if(tbody.childElementCount>=LAP_ROWS&&!tbody.closest('.lap-table-wrap').scrollTop)
    while(tbody.childElementCount>=LAP_ROWS)tbody.removeChild(tbody.lastChild);
  tbody.insertBefore(lapRowEl(r,isBest,p.rows.length-1),tbody.firstChild);
  if(quiet)return;
  var card=e?e.card:document.getElementById('rc-'+p.id);
  card.classList.remove('flash');void card.offsetWidth;card.classList.add('flash');
  // One listener per card: on a hidden tab the animation never ends, and one
  // per lap piled up.
  if(!card._fl){card._fl=true;card.addEventListener('animationend',()=>card.classList.remove('flash'));}
}
// ── Deleting a wrong lap ────────────────────────────────────────────────
// Tap a lap row (logged in): confirm, and the timer deletes that pass. Its
// time joins the next lap (the total stays), the last pass is just dropped;
// every browser reloads the laps, the goggles get the new lap count and best.
var lapDel=null;
function lapLabel(p,i){
  if(lapMode==='immediate')return (i+1)+'周目';
  return i===0?'ホールショット':i+'周目';
}
function openLapDelete(p,i){
  var r=p.rows[i];if(!r)return;
  if(!isAuthed){toast('🔒 ラップの削除にはログインが必要です');return;}
  lapDel={slot:p.id,index:i,lapTime:r.lapMs};
  var nm=p.name==='---'?'Ch'+(p.id+1):p.name;
  document.getElementById('lapDelWhat').textContent=nm+'　'+lapLabel(p,i)+'　'+fmt(r.lapMs);
  var next=p.rows[i+1],how;
  if(!next)how='この周を取り消します。次の周は、ひとつ前の通過から数えます。';
  else if(lapMode!=='immediate'&&i===0)how='この通過を取り消し、次の通過をホールショットにします。';
  else how='この通過をなかったことにして、次の周（'+lapLabel(p,i+1)+' '+fmt(next.lapMs)+'）と合わせて 1 周 '+fmt(r.lapMs+next.lapMs)+' にします。トータルタイムは変わりません。';
  document.getElementById('lapDelHow').textContent=how+' 全ブラウザ・順位表・ゴーグルの表示に反映します。';
  document.getElementById('lapDelModal').style.display='flex';
}
function closeLapDelete(){lapDel=null;document.getElementById('lapDelModal').style.display='none';}
async function confirmLapDelete(){
  var d=lapDel;closeLapDelete();if(!d)return;
  try{
    var r=await fetch('/api/laps/delete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(d)});
    if(r.ok)toast('🗑 ラップを削除しました');
    else{toast('⚠ ラップ一覧が更新されています。もう一度選んでください');syncLaps();}
  }catch(e){toast('⚠ 接続エラー');}
}
// One listener per card body (rows are redrawn often).
document.addEventListener('click',ev=>{
  var tr=ev.target.closest&&ev.target.closest('tbody tr[data-idx]');if(!tr)return;
  var m=tr.closest('[id^="lapBody"]');
  var s=m?parseInt(m.id.slice(7)):-1;
  if(s<0||!slots[s])return;
  openLapDelete(slots[s],parseInt(tr.dataset.idx));
});

// ── Ranking table ───────────────────────────────────────────────────────
// Every assigned pilot with best lap, laps and total time; rows ordered by
// the ranking rule from settings (rankMode), its column highlighted.
function completedLaps(p){return lapMode==='immediate'?p.lapCount:Math.max(0,p.lapCount-1);}
function fmtSec(s){s=Math.max(0,Math.ceil(s));return Math.floor(s/60)+':'+String(s%60).padStart(2,'0');}
var RANK_RULES=['周回数 → トータルタイム順','最速ラップ順','制限時間内の周回数 → 到達の早い順'];
function rankRows(){
  var rows=slots.filter(slotInUse).map(p=>({p:p,laps:completedLaps(p),best:p.bestLapMs||0,total:p.cumulative||0}));
  var byLaps=(a,b)=>(b.laps-a.laps)||((a.laps?a.total:0)-(b.laps?b.total:0))||(a.p.id-b.p.id);
  if(rankMode===1)rows.sort((a,b)=>((a.best?0:1)-(b.best?0:1))||(a.best-b.best)||byLaps(a,b));
  else rows.sort(byLaps);
  return rows;
}
function renderRanking(){
  var t=document.getElementById('rankTable');if(!t)return;
  var rule=document.getElementById('rankRule');
  if(rule)rule.textContent=RANK_RULES[rankMode]+(rankMode===2?'（制限 '+fmtSec(timeLimitSec)+(countLastLap?'・最終周あり':'・最終周なし')+'）':'');
  var rows=rankRows();
  var panel=document.getElementById('rankPanel');
  if(panel)panel.style.display=rows.length?'':'none';
  if(!rows.length){t.innerHTML='';return;}
  var lead=rows[0],key=rankMode===1?'best':'laps';
  var h='<thead><tr><th>順位</th><th class="l">パイロット</th>'
    +'<th class="'+(key==='best'?'key':'')+'">最速ラップ</th>'
    +'<th class="'+(key==='laps'?'key':'')+'">周回</th>'
    +'<th class="'+(key==='laps'?'key':'')+'">トータル</th><th>差</th></tr></thead><tbody>';
  var started=rows.some(r=>r.laps>0||r.best>0);
  rows.forEach((r,i)=>{
    var has=rankMode===1?r.best>0:r.laps>0;
    var gap='';
    if(i>0&&has){
      if(rankMode===1)gap='+'+((r.best-lead.best)/1000).toFixed(3);
      else if(r.laps<lead.laps)gap='-'+(lead.laps-r.laps)+'周';
      else gap='+'+((r.total-lead.total)/1000).toFixed(3);
    }
    var nm=r.p.name==='---'?'Ch'+(r.p.id+1):r.p.name;
    h+='<tr class="'+(started&&has&&i<3?'r'+(i+1):'')+'">'
      +'<td class="pos">'+(started&&has?(i+1):'–')+'</td>'
      +'<td class="name l"><span class="rank-dot" style="background:'+PCOLORS[r.p.id]+'"></span>'+esc(nm)+(r.p.done?' 🏁':'')+'</td>'
      +'<td class="'+(key==='best'?'key':'')+'">'+(r.best?fmt(r.best):'—')+'</td>'
      +'<td class="'+(key==='laps'?'key':'')+'">'+r.laps+'</td>'
      +'<td class="'+(key==='laps'?'key':'')+'">'+(r.laps?fmt(r.total):'—')+'</td>'
      +'<td class="gap">'+gap+'</td></tr>';
  });
  t.innerHTML=h+'</tbody>';
}

// Forget every lap on this browser (a new race, or Clear from any browser).
function resetLaps(){
  slots.forEach(p=>{
    p.lapCount=0;p.bestLapMs=0;p.lapTimes=[];p.cumulative=0;p.rows=[];p.lastTs=0;p.done=false;
    var e=p.el;
    var b=e?e.body:document.getElementById('lapBody'+p.id);if(b)b.innerHTML='';
    updateRaceCard(p);
  });
  renderRanking();
}

// ── Race state transitions ──────────────────────────────────────────────
// The timer runs the race and tells every browser over the WebSocket:
// race_ready ("レディ"), race_stage (3-2-1), race_start / race_resume,
// race_stop. The buttons only ask the timer, so the browser that pressed
// Start, every other browser and the goggles' OSD all follow one sequence.
// A lost message is put right by the 1 Hz race status (reconcileRace).
var startWatchdog=null;
function clearStartWatchdog(){if(startWatchdog){clearTimeout(startWatchdog);startWatchdog=null;}}

// ── Start delay (race_wait) ─────────────────────────────────────────────
// The timer waits startDelaySec before "レディ". Every browser shows the
// time left on the race clock and calls it out at the start of the wait
// and every 10 s: a chime, then "レーススタートまで残り N 秒です。".
var waitEnd=0,waitNextCall=0;
// srvAt: the timer's clock when it sent this (race_wait / status now), so
// the time the message spent on the way is taken off: counted from its
// arrival, the wait here ended a little after the timer's, and "レディ"
// came while the clock still showed 00:01.
function onRaceWait(sec,joined,srvAt){
  clearStartWatchdog();
  if(countdownH||raceRunning)return;
  var s=Math.ceil(sec);
  var late=srvAt!==undefined&&srvOff!==null?Math.min(2000,Math.max(0,serverNow()-srvAt)):0;
  waitEnd=performance.now()+sec*1000-late;
  // A fresh wait is called out at once; a browser joining one part way
  // through waits for the next multiple of 10.
  waitNextCall=joined?Math.floor((s-1)/10)*10:s;
  if(waitH)clearInterval(waitH);
  timerEl.classList.remove('running');timerEl.classList.add('waiting');
  var lbl=document.getElementById('waitLabel');if(lbl)lbl.style.display='block';
  var tick=()=>{
    var rem=waitEnd-performance.now();
    if(rem<=0){timerEl.textContent='00:00';return;}   // race_ready ends it
    var left=Math.ceil(rem/1000);
    timerEl.textContent=pad(Math.floor(left/60),2)+':'+pad(left%60,2);
    if(waitNextCall>0&&left<=waitNextCall){
      announceWait(waitNextCall);
      waitNextCall=Math.floor((waitNextCall-1)/10)*10;
    }
  };
  waitH=setInterval(tick,100);tick();
  setBtns(raceRunning);
}
function announceWait(n){
  ensureAudio();sfx.chime();
  if(voiceEnabled&&announceMode!=='none'&&announceMode!=='beep')
    setTimeout(()=>sayNow('レーススタートまで残り'+n+'秒です。'),450);
}
function endWait(){
  if(!waitH)return;
  clearInterval(waitH);waitH=null;
  timerEl.classList.remove('waiting');
  timerEl.textContent=raceClockText(timerFrozenMs);   // not the wait's last second
  var lbl=document.getElementById('waitLabel');if(lbl)lbl.style.display='none';
  setBtns(raceRunning);
}

function onRaceStart(ts){
  clearStartWatchdog();endWait();
  raceRunning=true;raceStarted=true;setBtns(true);startTimer(ts);
  lapEpoch++;resetLaps();
}
function onRaceResume(ts){
  clearStartWatchdog();
  raceRunning=true;raceStarted=true;setBtns(true);resumeTimer(ts);
}
// A start under way: "レディ" on every browser, then race_stage's countdown.
var readyUntil=0;   // until then the 1 Hz status mustn't undo the start
function onRaceReady(){
  clearStartWatchdog();endWait();
  if(countdownH)return;
  // The timer sends it twice (and in the 1 Hz status): say it once.
  if(performance.now()<readyUntil)return;
  readyUntil=performance.now()+2500;
  ['btnStart','btnClear'].forEach(id=>{var b=document.getElementById(id);if(b)b.disabled=true;});
  timerEl.classList.remove('running');
  timerEl.textContent=raceClockText(0);   // the race clock at its start until 3-2-1
  announceStart();
}
// The stop tone on every browser (Stop pressed elsewhere, or the race
// director); the browser that pressed Stop has already played it.
var stopToneAt=-1e9;
// The microphone heard a false start (ARM NOW to GO): the timer stops and
// clears the race right after this; every browser says why.
// The microphone's sound signal did something (mic_cmd): say so on every browser.
function onMicCmd(cmd){
  if(cmd==='start')toast('🎤 音の合図でスタートします',3000);
  else if(cmd==='start_now'){ensureAudio();sfx.go();toast('🎤 音の合図でスタート（計測開始）',3000);}
  else if(cmd==='clear')toast('🎤 音の合図でクリアしました',3000);
}
function onFalseStart(){
  if(countdownH){clearInterval(countdownH);countdownH=null;}
  ensureAudio();sfx.stop();
  toast('🚫 フライング — レースを中止しました',4000);
  if(voiceEnabled&&announceMode!=='none'&&announceMode!=='beep')
    setTimeout(()=>sayNow('フライングです。レースを中止します。'),500);
}
function onRaceStop(elapsed){
  if(waitH)endWait();   // start called off during the wait
  if(raceRunning&&performance.now()-stopToneAt>2000){ensureAudio();sfx.stop();}
  if(countdownH){clearInterval(countdownH);countdownH=null;}   // stopped before the start
  raceRunning=false;setBtns(false);stopTimer(elapsed);
}

function startRace(){
  ensureAudio();warmSpeech();
  ['btnStart','btnClear'].forEach(id=>{var b=document.getElementById(id);if(b)b.disabled=true;});
  var fail=()=>{setBtns(raceRunning);toast('⚠️ スタート 通信エラー');};
  fetch('/api/race/start',{method:'POST'})
    .then(r=>{if(!r.ok)throw 0;
      // Nothing came back (no race_ready / race_resume): give the buttons back.
      clearStartWatchdog();
      startWatchdog=setTimeout(()=>{if(!raceRunning&&!countdownH)setBtns(raceRunning);},3000);
    })
    .catch(fail);
}
// 3-2-1 before the start, on race_stage (every browser).
function showCountdown(){
  if(countdownH)return;   // already counting down
  ensureAudio();sfx.count();
  ['btnStart','btnClear'].forEach(id=>{var b=document.getElementById(id);if(b)b.disabled=true;});
  var cdStart=performance.now();
  timerEl.classList.remove('running');
  timerEl.textContent='3.00';
  countdownH=setInterval(()=>{
    var rem=Math.max(0,3000-(performance.now()-cdStart));
    timerEl.textContent=(rem/1000).toFixed(2);
    if(rem===0){clearInterval(countdownH);countdownH=null;
      // No start followed (stopped meanwhile): give the buttons back.
      setTimeout(()=>{if(!raceRunning&&!countdownH)setBtns(raceRunning);},2500);}
  },50);
}
function stopRace(){
  ensureAudio();sfx.stop();stopToneAt=performance.now();
  fetch('/api/race/stop',{method:'POST'}).catch(()=>toast('⚠️ ストップ 通信エラー'));
}
async function clearAllLaps(){
  // Always ask the timer: it clears every browser (race_clear), even when
  // there are no laps yet (a stopped race with its clock still showing).
  var laps=()=>slots.some(p=>p.lapCount>0),hasData=laps(),done=sayWaiting(T_WAITING),j;
  var send=()=>fetchT('/api/race/save',{method:'POST'},10000,async r=>r.ok?await r.json():null);
  try{
    try{j=await send();}
    catch(e){
      // No answer. The laps are gone (race_clear came): only the answer was
      // lost. Sent again only while this page hears the timer and no race is
      // on: the timer clears a race that is running, too, and the next one
      // may have been started since.
      if(hasData&&!laps()){done();return;}
      if(raceRunning||waitH||countdownH||performance.now()<readyUntil||performance.now()-wsLastMsg>3000)throw e;
      j=await send();
    }
    if(j){
      if(j.saved)toast('✅ レース結果をSDに保存しました');
      else if(j.reason==='off')toast('ℹ️ SDログOFF — 未保存のままクリアしました');
      else if(j.reason==='empty'){if(hasData&&laps())toast('記録なし');}
      else toast('⚠️ SDカードなし — 未保存のままクリアしました',3500);
    }
    else toast('⚠️ SD保存エラー');
  }catch(e){done();toast('⚠️ 接続エラー — クリアできませんでした');return;}
  done();onRaceClear();
}
// Clear from any browser (race_clear) or this one.
function onRaceClear(){
  endWait();
  stopTimer();
  timerFrozenMs=0;
  timerEl.textContent=raceClockText(0);
  lapEpoch++;resetLaps();
  // Pilots who left during the race (auto in races): their cards go now.
  var hadGone=slots.some(p=>p.gone);
  slots.forEach(p=>{p.gone=false;});
  if(hadGone){buildRaceCards();buildCalibCards();}
  // Clear ends the race; next Start is a fresh race.
  raceStarted=false;
  setBtns(false);
}

function setBtns(running){
  // Viewers (unauthed) can never operate race controls regardless of state.
  var locked=!isAuthed,waiting=!!waitH;
  // Stopped for a full RSSI record: no carrying on, Clear first.
  document.getElementById('btnStart').disabled=locked||running||waiting||recFull;
  // Stop also calls off a delayed start.
  document.getElementById('btnStop').disabled=locked||(!running&&!waiting);
  // Clear is only allowed while stopped (not during a running race).
  var btnClear=document.getElementById('btnClear');
  if(btnClear)btnClear.disabled=locked||running||waiting;
  // Lap buttons on the race cards: admins, while the race runs.
  document.querySelectorAll('.lap-btn').forEach(b=>b.disabled=locked||!running);
  // The tournament's heat on the race tab: its 欠场 can change until the start.
  if(typeof tourRaceChanged==='function')tourRaceChanged();
}
// Record a lap for this pilot now (a gate pass missed by the receiver).
async function manualLap(slot,btn){
  if(!isAuthed||!raceRunning)return;
  if(btn){btn.classList.add('hit');setTimeout(()=>btn.classList.remove('hit'),300);}
  try{
    var r=await fetch('/api/laps/manual',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({slot:slot})});
    if(!r.ok)toast('⚠ レース中だけ記録できます');
  }catch(e){toast('⚠ 接続エラー');}
}
// finished: the firmware's verdict for this lap (it knows the holeshot lap
// doesn't count). Without it, count laps the same way: the holeshot isn't a lap.
function checkFinished(p,finished){
  var tot=parseInt(document.getElementById('totalLaps').value)||0;
  if(finished===undefined){
    var laps=lapMode==='immediate'?p.lapCount:p.lapCount-1;
    finished=raceRunning&&tot>0&&laps===tot;
  }
  if(finished){
    ensureAudio();sfx.finish();
    if(voiceEnabled&&announceMode!=='beep'&&announceMode!=='none'){
      speak(getSpokenName(p)+'、フィニッシュ',null,30000);   // after the lap call, through the queue
    }
  }
}
