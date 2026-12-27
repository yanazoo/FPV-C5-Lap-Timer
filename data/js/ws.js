'use strict';

var wsConn=null,wsRetry=1000,wsLastMsg=0;
var wsDot=document.getElementById('wsDot');

function wsConnect(){
  var c=new WebSocket('ws://'+location.host+'/ws');
  wsConn=c;wsLastMsg=performance.now();
  c.onopen=()=>{wsRetry=1000;wsLastMsg=performance.now();wsDot.className='ws-dot connected';sendHello();};
  c.onerror=()=>c.close();
  c.onclose=ev=>{
    if(wsConn!==c)return;   // replaced already
    wsDot.className='ws-dot disconnected';
    // 4001: the timer closed this viewer (more viewers than allowed). Don't
    // come straight back (that would push another viewer out): ask first.
    if(ev&&ev.code===4001){wsConn=null;showKicked();return;}
    setTimeout(()=>{wsRetry=Math.min(wsRetry*2,4000);wsConnect();},wsRetry);
  };
  c.onmessage=e=>{if(wsConn!==c)return;wsLastMsg=performance.now();var d;try{d=JSON.parse(e.data);}catch(ex){return;}onMsg(d);};
}
// Tell the timer who this browser is: a logged-in admin (token) gets RSSI
// telemetry and keeps its connection; the timer takes its date from admins
// only (it has no clock of its own).
function sendHello(){
  if(!wsConn||wsConn.readyState!==1)return;
  try{wsConn.send(JSON.stringify({type:'hello',token:authToken,epoch:Date.now(),tz:-new Date().getTimezoneOffset()}));}catch(e){}
}
function showKicked(){
  var w=document.getElementById('kickedWhy');
  if(w)w.textContent='観戦の接続台数が上限に達したため、古い接続から切断しました。';
  var m=document.getElementById('kickedModal');if(m)m.style.display='flex';
  // The viewer places as the timer has them now (this WiFi mode).
  fetch('/api/conn',{cache:'no-store'}).then(r=>r.ok?r.json():null).then(c=>{
    if(!c||!w||c.viewerLimit===undefined)return;
    w.textContent='観戦の枠（'+(c.ap?'ホストモード':'クライアントモード')+'：'+c.viewerLimit+' 台）がいっぱいになったため、古い接続から切断しました。';
  }).catch(()=>{});
}
function wsReconnectNow(){
  var m=document.getElementById('kickedModal');if(m)m.style.display='none';
  wsRetry=1000;wsConnect();
}
// The timer sends its status every second: five seconds of silence means
// the connection is stuck (WiFi hiccup, phone woke from sleep). Connect
// anew instead of showing a frozen race; not after the old one has closed
// (over a dead link the browser waits up to a minute for that).
setInterval(()=>{
  var c=wsConn;if(!c)return;
  var quiet=performance.now()-wsLastMsg;
  if((c.readyState===1&&quiet>5000)||(c.readyState===0&&quiet>10000)){
    wsDot.className='ws-dot disconnected';wsConnect();try{c.close();}catch(e){}
  }
},1000);
// The timer's answer to hello: a token it doesn't know (it restarted, or the
// login lapsed) leaves this tab a viewer.
function onHelloReply(d){
  if(d.admin||!isAuthed)return;
  dropAuth();
  if(activeTab!=='race')switchTab('race');
  toast('🔒 ログインが切れました。もう一度ログインしてください');
}

// The race as the timer sees it (1 Hz status): put this browser right if it
// missed a start, stop, clear or lap.
var seenEpoch=null;
function reconcileRace(r){
  noteServerTime(r.now);
  // A delayed start under way (joined late, or race_wait lost).
  if(r.wait>0&&!waitH&&!countdownH&&!raceRunning&&performance.now()>=readyUntil){onRaceWait(r.wait/1000,true,r.now);return;}
  if(waitH){
    if(!r.wait&&!r.run&&performance.now()>waitEnd+2000)endWait();   // called off elsewhere, race_stop lost
    else return;
  }
  // Saying "レディ" and this browser missed race_ready: say it now.
  if(r.ready>0&&!countdownH&&!raceRunning&&performance.now()>=readyUntil){onRaceReady();return;}
  if(countdownH||performance.now()<readyUntil)return;   // a start is under way
  var epochChanged=seenEpoch!==null&&r.epoch!==seenEpoch;
  seenEpoch=r.epoch;
  if(r.run&&!raceRunning){
    raceRunning=true;raceStarted=true;setBtns(true);resumeTimer(r.now-r.el);
  }else if(!r.run&&raceRunning){
    raceRunning=false;setBtns(false);stopTimer(r.el);
  }else if(!r.run&&!r.paused&&(epochChanged||timerFrozenMs||raceStarted)&&r.laps===0){
    onRaceClear();   // cleared elsewhere
  }
  var mine=slots.reduce((n,p)=>n+p.lapTimes.length,0);
  // Not again for a number of laps the list has already been read at: it
  // would only say the same (a count that can't agree had every browser
  // fetch and redraw all the laps every second).
  // Nor after a start or a clear, with no laps here or there: every browser
  // asked in the same moment, which took all the connections the timer has
  // (16), and the organiser's next step waited seconds for one.
  if(!lapTimer&&((epochChanged&&(mine||r.laps))||(mine!==r.laps&&!(lapSynced&&lapSynced.epoch===r.epoch&&lapSynced.n===r.laps))))syncLaps();
}

function onMsg(d){
  if(d.type==='tour_changed'){if(typeof tourChanged==='function')tourChanged(d);return;}
  if(d.type==='reload'){
    // An admin asked every page to reload: spread over a second or so, so
    // the timer isn't asked for every page at once.
    toast('🔁 画面を再読み込みします…',3000);
    setTimeout(()=>location.reload(),300+Math.random()*1500);
    return;
  }
  if(d.type==='init'){
    // The timer restarted since this page loaded (or has a new web UI):
    // start over from a fresh page.
    if(d.boot){
      if(seenBoot&&d.boot!==seenBoot){location.reload();return;}
      seenBoot=d.boot;
    }
    raceRunning=d.raceRunning||false;
    raceStarted=!!(d.raceRunning||d.racePaused||(d.pilots||[]).some(pd=>pd.lapCount>0));
    setBtns(raceRunning);
    srvOff=null;   // a new connection: measure the timer's clock afresh (it may have restarted)
    noteServerTime(d.now);
    timerFrozenMs=d.raceElapsedMs||0;
    if(raceRunning)resumeTimer(d.now!==undefined?d.raceStartMs:undefined);
    else{
      // Not running on the timer: stop a clock this browser was still running.
      if(timerH){clearInterval(timerH);timerH=null;timerEl.classList.remove('running');}
      timerEl.textContent=raceClockText(d.racePaused?timerFrozenMs:0);
      if(!d.racePaused)timerFrozenMs=0;
    }
    if(d.sdPresent!==undefined)updateSdSection(d.sdPresent);
    applySettings(d);
    (d.pilots||[]).forEach(pd=>{
      var p=slots[pd.slot];if(!p)return;
      p.name=pd.name||'---';p.yomi=pd.yomi||'';p.rosterIdx=pd.rosterIdx;p.freq=pd.freq||0;p.gone=!!pd.gone;
      p.rssi=pd.rssi||0;p.crossing=pd.crossing||false;
      if(pd.enter!==undefined){p.enterRssi=pd.enter;syncCalibSliders(pd.slot,pd.enter,p.exitRssi);}
      if(pd.exit!==undefined){p.exitRssi=pd.exit;syncCalibSliders(pd.slot,p.enterRssi,pd.exit);}
      activeSlotsLocal[pd.slot]=pd.rosterIdx;
      pushChart(p.id,p.rssi,p.crossing);
    });
    if(raceKey!==slotsKey())buildRaceCards();
    if(gotInit&&calibKey!==slotsKey())buildCalibCards();
    slots.forEach(p=>updateRaceCard(p));
    // Connected again: what changed meanwhile.
    rosterWant=d.rr;
    if(gotInit&&d.rr!==undefined&&d.rr!==rosterRev)rosterSoon();
    if(gotInit&&d.tourRev!==undefined&&window.tourAsked&&typeof tourChanged==='function')tourChanged({rev:d.tourRev});
    // The lap list is asked for only when the race has laps.
    if((d.pilots||[]).some(pd=>pd.lapCount>0)){if(gotInit)syncLapsSoon();else syncLaps();}
    else resetLaps();
    gotInit=true;
    return;
  }
  if(d.type==='settings'){applySettings(d);return;}
  if(d.type==='hello'){onHelloReply(d);return;}
  if(d.type==='race_wait'){if(d.now)noteServerTime(d.now);onRaceWait(d.sec,false,d.now);return;}
  if(d.type==='false_start'){onFalseStart();return;}
  if(d.type==='mic_cmd'){onMicCmd(d.cmd);return;}
  if(d.type==='calib'){
    // Thresholds saved on some browser (this one included).
    var rd=rosterById[d.id];if(rd){rd.enter=d.enter;rd.exit=d.exit;}
    slots.forEach(p=>{if(p.rosterIdx===d.id){p.enterRssi=d.enter;p.exitRssi=d.exit;
      if(!editing('pane-calib'))syncCalibSliders(p.id,d.enter,d.exit);}});
    if(!editing('pane-config')&&typeof renderRoster==='function'&&editingRosterId===null)renderRoster();
    return;
  }
  if(d.type==='config_changed'){
    // Another browser saved these settings: reload the forms (not mid-edit).
    if(d.what==='elrs'&&typeof loadElrsSettings==='function'&&!editing('pane-config'))loadElrsSettings();
    if(d.what==='net'&&typeof loadNetSettings==='function'&&!editing('pane-config'))loadNetSettings();
    if(d.what==='mic'&&activeTab==='calib'&&typeof loadMic==='function'&&!editing('pane-calib'))loadMic();
    return;
  }
  if(d.type==='active_update'){
    (d.pilots||[]).forEach(pd=>{
      var p=slots[pd.slot];if(!p)return;
      p.name=pd.name||'---';p.yomi=pd.yomi||'';p.rosterIdx=pd.rosterIdx;p.freq=pd.freq||0;p.gone=!!pd.gone;
      if(pd.enter!==undefined){p.enterRssi=pd.enter;syncCalibSliders(pd.slot,pd.enter,p.exitRssi);}
      if(pd.exit!==undefined){p.exitRssi=pd.exit;syncCalibSliders(pd.slot,p.enterRssi,pd.exit);}
      activeSlotsLocal[pd.slot]=pd.rosterIdx;
      updateRaceCard(p);
    });
    // Only what changed: rebuilding made the cards blink and emptied the
    // calibration waveforms, and every browser read the whole roster again
    // at every heat.
    if(raceKey!==slotsKey())buildRaceCards();
    if(calibKey!==slotsKey())buildCalibCards();
    rosterWant=d.rr;
    if(d.rr===undefined||d.rr!==rosterRev)rosterSoon();
    else{
      rosterData.forEach(r=>{r.activeSlot=activeSlotsLocal.indexOf(r.id);});
      if(editingRosterId===null&&!editing('pane-config'))renderRoster();
    }
    return;
  }
  if(d.type==='c5'){
    if(d.race)reconcileRace(d.race);
    c5Status=d;updateHeaderStatus();
    if(d.race&&d.race.recFull!==undefined&&!!d.race.recFull!==recFull){recFull=!!d.race.recFull;setBtns(raceRunning);}
    if(activeTab==='config'){renderC5Status();if(typeof updateLinkBadges==='function'){updateLinkBadges();renderCandidates();}}
    return;
  }
  if(d.type==='vtx_auto'){if(isAuthed&&typeof onVtxAuto==='function')onVtxAuto(d);return;}
  if(d.type==='auto_assign'){if(isAuthed&&typeof onAutoAssign==='function')onAutoAssign(d);return;}
  if(d.type==='rssi_all'){
    noteServerTime(d.ts);
    // "h" / "mich": the readings of the messages this browser was too busy
    // for (100 ms apart, before this one), so the waveform has no gaps.
    if(typeof pushMic==='function'){(d.mich||[]).forEach(pushMic);if(d.mic!==undefined)pushMic(d.mic);}
    if(activeTab==='calib')(d.p||[]).forEach(x=>(x.h||[]).forEach(v=>pushChart(x.pilot,v&0x7fff,v>>15)));
    (d.p||[]).forEach(x=>{x.type='rssi';x.ts=d.ts;onMsg(x);});
    return;
  }
  if(d.type==='rssi'){
    var s=d.pilot;if(s<0||s>=N)return;
    var p=slots[s];
    p.rssiSignal=d.signal!==false;
    p.rssi=p.rssiSignal?(d.rssi!==undefined?d.rssi:p.rssi):0;
    p.crossing=p.rssiSignal&&(d.crossing!==undefined?d.crossing:p.crossing);
    // Enter/exit cues — audio is tab-independent during a race or calibration.
    // The firmware counts every gate entry and exit (en / ex); a crossing
    // shorter than the 10 Hz telemetry would never show up as a change of
    // the crossing flag, so the tones follow the counters instead.
    var tonesOn=raceRunning||activeTab==='calib';
    if(d.en!==undefined&&d.ex!==undefined){
      var newEnter=p.enCnt!==undefined&&((d.en-p.enCnt)&0xFFFF)>0;
      var newExit=p.exCnt!==undefined&&((d.ex-p.exCnt)&0xFFFF)>0;
      p.enCnt=d.en;p.exCnt=d.ex;
      if(tonesOn&&(newEnter||newExit)){
        ensureAudio();
        if(newEnter)sfx.enter(s);
        // Both in one sample: a short pass. Let the enter tone be heard first.
        if(newExit){if(newEnter)setTimeout(()=>sfx.exit(s),120);else sfx.exit(s);}
      }
    }
    // Per-tab DOM work: only touch the widgets of the visible tab. The hot
    // RSSI path (up to 80 msgs/s with 8 slots) skips everything off-screen.
    if(activeTab==='race'){
      updateRaceCard(p);
    } else if(activeTab==='calib'){
      var calR=p.calRssiEl||(p.calRssiEl=document.getElementById('calRssi'+s));
      if(calR){var cv=p.rssiSignal?p.rssi:'---';if(calR._v!==cv){calR.textContent=cv;calR._v=cv;}}
      pushChart(s,p.rssiSignal?p.rssi:0,p.crossing);
    }
    return;
  }
  if(d.type==='lap'){
    if(lapSync)lapSync.live.push(d);   // the lap list on its way may not have it
    applyLap(d,false);
    return;
  }
  if(d.type==='race_ready'){if(!raceRunning)onRaceReady();return;}
  if(d.type==='race_stage'){if(!raceRunning)showCountdown();return;}
  if(d.type==='race_clear'){recFull=false;onRaceClear();return;}
  if(d.type==='last_race_changed'){if(typeof rrLastChanged==='function')rrLastChanged(d);return;}
  if(d.type==='laps_changed'){lapEpoch++;syncLapsSoon();return;}   // a lap was deleted
  if(d.type==='time_up'){toast('⏱ 時間切れ');return;}
  if(d.type==='race_start'){onRaceStart(d.ts);return;}
  if(d.type==='race_resume'){onRaceResume(d.ts);return;}
  if(d.type==='race_stop'){onRaceStop(d.elapsed);return;}
  if(d.type==='rec_full'){
    recFull=true;setBtns(raceRunning);
    toast(d.refused?'⚠ RSSI の記録時間に達したレースは再開できません。クリアしてから新しくスタートしてください'
      :'⏹ RSSI の記録時間（'+(REC_MIN_LABEL[d.min]||d.min+' 分')+'）に達したので、レースをストップしました。続けるにはクリアしてください',10000);
    return;}
  if(d.type==='sd_status'){updateSdSection(d.present);return;}
  if(d.type==='sd_erased'){if(typeof onSdErased==='function')onSdErased(d);return;}
}

// Header: C5 receiver and ELRS link at a glance.
function updateHeaderStatus(){
  var el=document.getElementById('c5Badge');if(!el||!c5Status)return;
  var c=c5Status,e=c.elrs||{};
  var ok=c.online&&c.scanning;
  // One lamp per link: green when connected, red when not.
  function lamp(name,on){return '<span class="st '+(on?'ok':'ng')+'">'+name+'<i>●</i></span>';}
  el.innerHTML=lamp('C5',ok)+(e.enabled?lamp('OSD',!!e.connected):'');
  el.className='c5-badge '+(ok&&(!e.enabled||e.connected)?'ok':'ng');
  el.title='C5: '+(c.online?c.state:'OFFLINE')+(e.enabled?' / ELRS: '+(e.connected?e.peer:'未接続'):'');
  var t=document.getElementById('cpuTemp');
  if(t){
    // The chip's temperature, coloured by how hot: up to 69 C as usual,
    // 70-84 C yellow (check the place and the air around it), 85 C and over
    // red (cool it down soon).
    var ct=c.cpuTemp;
    t.textContent=ct!==undefined?'CPU '+ct+'℃':'';
    t.classList.toggle('warm',ct!==undefined&&ct>=70&&ct<85);
    t.classList.toggle('hot',ct!==undefined&&ct>=85);
    t.title='タイマー（ESP32-S3）のチップの温度'+(ct>=85?'：高温です。早めに冷やしてください':ct>=70?'：高めです。置き場所・通気を見直してください':'');
  }
  renderWifiRssi(c.wifi);
  renderVbat(c.bat);
}
// The timer's WiFi in the header. Client mode: the router's signal as 4
// bars and dBm (-55 and up 4 bars, -65 3, -75 2 green / yellow, below
// that 1 red). Host mode: the devices on the timer's access point.
function renderWifiRssi(w){
  var el=document.getElementById('wifiRssi');if(!el)return;
  if(!w){el.innerHTML='';el.className='wifi-rssi';el.title='';return;}
  if(w.rssi!==undefined){
    var r=w.rssi,n=r>=-55?4:r>=-65?3:r>=-75?2:1;
    el.className='wifi-rssi '+(n>=3?'good':n===2?'weak':'bad');
    el.innerHTML='<span class="wifi-bars">'+[1,2,3,4].map(k=>'<i'+(k<=n?' class="on"':'')+'></i>').join('')+'</span>'+r+'dBm';
    el.title='タイマーの WiFi：'+(w.ssid?'「'+w.ssid+'」':'ルーター')+(w.ch?' ch'+w.ch:'')+' の電波 '+r+' dBm'
      +(n===1?'（弱い：タイマーかルーターの置き場所を見直してください）':n===2?'（やや弱い）':'');
  }else if(w.ap){
    el.className='wifi-rssi';
    el.textContent='ホスト '+(w.n||0)+'台';
    el.title='タイマーの WiFi：ホストモード（タイマーのアクセスポイントに '+(w.n||0)+' 台がつながっています）';
  }else{el.className='wifi-rssi bad';el.textContent='WiFi 未接続';el.title='タイマーの WiFi：ルーターにつながっていません';}
}

// tries: a request lost on the way (a busy WiFi) is asked for again; a page
// left without its roster showed no pilots to pick.
var rosterRev=null,rosterWant;   // the roster read, and the timer's (init, active_update "rr")
var rosterTimer=0;
// The roster changed: read it, viewers spread over a second or so (the timer
// has 16 connections for every browser together).
function rosterSoon(){
  clearTimeout(rosterTimer);
  rosterTimer=setTimeout(()=>loadRoster(),isAuthed?50:200+Math.random()*1300);
}
// The roster read, or the channels changed: the lists that show them.
function rosterShow(){
  if(editingRosterId===null)renderRoster();
  applyActiveToSlots();
  if(typeof tour!=='undefined'&&tour&&typeof renderTour==='function')renderTour();   // a VTX changed: the heats' channels
}
var rosterAsked=0,rosterGot=0;
async function loadRoster(tries){
  try{
    var want=rosterWant,me=++rosterAsked;
    var list=await fetchT('/api/pilots',null,10000,r=>{if(!r.ok)throw 0;return r.json();});
    if(me<rosterGot)return;   // asked for later, here sooner: that one is newer
    rosterGot=me;rosterData=list;
    rosterRev=want===undefined?null:want;
    rebuildRosterIndex();
    rosterShow();
    if(tries){buildRaceCards();buildCalibCards();}   // a late roster: show it
    if(typeof loadTour==='function'&&!window.tourAsked){window.tourAsked=true;loadTour();}   // the race tab's banner
  }catch(e){
    tries=tries||0;
    if(tries<3)setTimeout(()=>loadRoster(tries+1),1500*(tries+1));
  }
}

async function loadActive(){
  try{
    var ra=await fetch('/api/active');if(!ra.ok)return;
    (await ra.json()).forEach(a=>{
      activeSlotsLocal[a.slot]=a.rosterIdx;
      var p=slots[a.slot];p.rosterIdx=a.rosterIdx;p.name=a.name||'---';p.yomi=a.yomi||'';p.freq=a.freq||0;
      if(a.enter!==undefined)p.enterRssi=a.enter;
      if(a.exit!==undefined)p.exitRssi=a.exit;
    });
  }catch(e){}
}

// Opening the page. The timer's init message (sent as the WebSocket opens)
// already carries the SD card state, the pilots on each channel and the
// settings, so only the roster is asked for. Every request less matters:
// the timer answers them one at a time. Without init after 1.5 s (a slow
// WebSocket), those are fetched as well.
var gotInit=false;
async function loadAll(){
  for(var i=0;i<30&&!gotInit;i++)await new Promise(r=>setTimeout(r,50));
  var viaInit=gotInit;
  if(!viaInit){
    try{
      var rs=await fetch('/api/sd/status');
      if(rs.ok){var sd=await rs.json();updateSdSection(sd.present);}
    }catch(e){}
    await loadActive();
  }
  await loadRoster();
  buildRaceCards();buildCalibCards();
  slots.forEach(p=>syncCalibSliders(p.id,p.enterRssi,p.exitRssi));

  // The timer's settings are the same for every browser: take them from it.
  if(!viaInit){
    try{
      var rg=await fetch('/api/settings');
      if(rg.ok)applySettings(await rg.json());
    }catch(e){}
  }

  var am=document.getElementById('announceMode');if(am)am.value=announceMode;
  var sr=document.getElementById('speechRate');if(sr)sr.value=speechRate;
  var srN=document.getElementById('speechRateN');if(srN)srN.value=speechRate;
  refreshVoiceBtns();
  slots.forEach(p=>updateRaceCard(p));
}

// ── Keeping every browser the same ──────────────────────────────────────
// The timer is the one source of truth: laps, race state and settings come
// from it (init, lap, race_*, settings), so all browsers show the same
// thing, including one opened or reconnected in the middle of a race.

var lapSync=null;     // the lap list being fetched: {live: laps that came meanwhile, again}
var lapSynced=null;   // the last list read: {epoch, n}
var lapSyncFails=0;

// One lap, live (sound and voice) or replayed from the lap list (quiet).
function applyLap(d,quiet){
  var s=d.pilot;if(s<0||s>=N)return;
  var p=slots[s];
  if(d.ts){if(p.lastTs&&d.ts<=p.lastTs)return;p.lastTs=d.ts;}   // already shown
  if(d.name&&d.name!=='---')p.name=d.name;
  if(d.yomi!==undefined)p.yomi=d.yomi;
  p.lapCount=d.lapCount!==undefined?d.lapCount:p.lapCount+1;
  var lapMs=d.lapTime||0;
  // Defense in depth: never let an implausible lap time (corrupted ts /
  // unsigned-wrap from any source) poison the cumulative or best display.
  if(lapMs<0||lapMs>3600000)lapMs=0;
  p.lapTimes.push(lapMs);
  var _isHS=(lapMode==='holeshot'&&p.lapCount===1);
  var _cum;if(_isHS){_cum=lapMs;}else{p.cumulative+=lapMs;_cum=p.cumulative;}
  // Firmware is authoritative for best lap (it knows the HS exclusion).
  if(d.bestLap!==undefined)p.bestLapMs=d.bestLap;
  else if(!_isHS&&lapMs>0&&(!p.bestLapMs||lapMs<p.bestLapMs))p.bestLapMs=lapMs;
  if(d.finished)p.done=true;
  updateRaceCard(p);addLapRow(p,lapMs,_cum,quiet);
  renderRanking();
  if(quiet)return;
  // No lap tone: a lap is recorded as the pilot leaves the gate, so the
  // gate exit tone (RotorHazard style) marks it, and the voice calls it.
  // A best-lap fanfare (the same "piro" notes) is gone too.
  speak(buildSpeech(p,p.lapCount,lapMs),'lap'+p.id);
  checkFinished(p,d.finished);   // "…、フィニッシュ" after the lap time
}

// The race's laps as a list [slot, ms, ts], oldest first, taken over in one
// go. A pilot whose laps are shown already is left alone, so nothing blinks.
function setLaps(list){
  var by=slots.map(()=>[]),changed=false;
  list.forEach(l=>{var ms=l[1]>0&&l[1]<=3600000?l[1]:0;if(by[l[0]])by[l[0]].push([ms,l[2]]);});
  slots.forEach((p,s)=>{
    var a=by[s];
    if(a.length)p.lastTs=a[a.length-1][1];
    if(p.lapCount===a.length&&p.lapTimes.length===a.length&&a.every((l,i)=>l[0]===p.lapTimes[i]))return;
    changed=true;
    if(a.length<p.lapTimes.length)p.done=false;
    if(!a.length)p.lastTs=0;
    p.lapCount=a.length;p.lapTimes=a.map(l=>l[0]);p.bestLapMs=0;p.cumulative=0;
    var hs=lapMode==='holeshot';
    p.rows=a.map((l,i)=>{
      if(hs&&i===0)return {label:'HS',lapMs:l[0],cum:l[0]};
      p.cumulative+=l[0];
      if(l[0]&&(!p.bestLapMs||l[0]<p.bestLapMs))p.bestLapMs=l[0];
      return {label:hs?i:i+1,lapMs:l[0],cum:p.cumulative};
    });
    updateRaceCard(p);renderLapRows(p);
  });
  if(changed)renderRanking();
}
// syncLaps() for what every browser hears in the same moment (a lap deleted,
// the WiFi back): viewers each a little later, so they don't take all the
// timer's connections at once.
var lapTimer=0;
function syncLapsSoon(){
  clearTimeout(lapTimer);
  lapTimer=setTimeout(()=>{lapTimer=0;syncLaps();},isAuthed?0:100+Math.random()*900);
}
// Take the race's laps from the timer (after connecting or reconnecting,
// which may be mid-race or after laps this browser missed). Laps that come
// in meanwhile are shown and called as always: they used to wait for the
// list, and with a request lost on a busy WiFi the voice went silent.
async function syncLaps(){
  if(lapSync){lapSync.again=true;return;}
  var me=lapSync={live:[],again:false},epoch=lapEpoch,ep=seenEpoch,list=null;
  try{list=await fetchT('/api/laps?c=1',null,10000,r=>r.ok?r.json():null);}catch(e){}
  lapSync=null;
  if(list){
    lapSyncFails=0;
    // (an older firmware: a list of objects)
    var rows=Array.isArray(list)?list.map(l=>[l.slot,l.lapTime,l.ts]):list.laps,n=rows.length;
    if(epoch===lapEpoch){   // no Start / Clear meanwhile
      var last={};rows.forEach(l=>{last[l[0]]=l[2];});
      me.live.forEach(d=>{if(!(last[d.pilot]>=d.ts))rows.push([d.pilot,d.lapTime||0,d.ts]);});
      setLaps(rows);
      lapSynced={epoch:ep,n:n};
      if(typeof rrLapsChanged==='function')rrLapsChanged();
    }
    if(me.again)setTimeout(syncLaps,200);
  }else setTimeout(syncLaps,Math.min(10000,2000*++lapSyncFails));
}

function setField(id,v){var e=document.getElementById(id);if(e&&document.activeElement!==e)e.value=v;}
// Is the user typing in this pane? (then don't overwrite the form)
function editing(paneId){
  var a=document.activeElement,p=document.getElementById(paneId);
  return !!(a&&p&&p.contains(a)&&/^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName));
}
// Race settings from the timer (init, /api/settings, or a settings broadcast).
function applySettings(st){
  if(st.lapMode!==undefined){lapMode=st.lapMode===1?'immediate':'holeshot';localStorage.setItem('lapMode',lapMode);}
  if(st.cooldownMs!==undefined){cooldownMs=st.cooldownMs;localStorage.setItem('cooldownMs',cooldownMs);}
  if(st.sdLogMode!==undefined){sdLogMode=st.sdLogMode===2?'off':(st.sdLogMode===1?'rotate':'always');localStorage.setItem('sdLogMode',sdLogMode);}
  setField('lapModeSelect',lapMode);
  setField('sdLogModeSelect',sdLogMode);
  setField('cooldownInput',(cooldownMs/1000).toFixed(1));
  if(st.totalLaps!==undefined)setField('totalLaps',st.totalLaps);
  if(st.gain!==undefined)setField('gainInput',st.gain);
  if(st.rankMode!==undefined){rankMode=st.rankMode;timeLimitSec=st.timeLimitSec||120;countLastLap=st.countLastLap!==false;
    showRaceRules();renderRanking();}
  if(st.startDelayOn!==undefined)startDelayOn=!!st.startDelayOn;
  if(st.startDelaySec!==undefined){startDelaySec=st.startDelaySec||10;showStartDelay();}
  if(st.vtxAuto!==undefined&&typeof showVtxAuto==='function'){vtxAuto=st.vtxAuto!==false;showVtxAuto();}
  if(st.recMin!==undefined&&typeof showRecMin==='function')showRecMin(st);
  if(st.assignMode!==undefined&&typeof showAssignMode==='function'){assignMode=st.assignMode===1||st.assignMode===2?st.assignMode:0;showAssignMode();}
  slots.forEach(p=>updateRaceCard(p));
}

// App init
buildRaceCards();
buildCalibCards();
applyAuthState();
wsConnect();
loadAll();
