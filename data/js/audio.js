'use strict';

var actx=null,audioUnlocked=false;
function ensureAudio(){
  try{
    if(!actx)actx=new(window.AudioContext||window.webkitAudioContext)();
    // Not running: "suspended", or iOS's "interrupted" (after a phone call,
    // the lock screen, another app's sound).
    if(actx.state!=='running')actx.resume();
    // Android Chrome only fully unlocks WebAudio when an actual node has
    // produced output inside a user gesture; resume() alone is not enough.
    if(!audioUnlocked){
      var o=actx.createOscillator(),g=actx.createGain();
      g.gain.value=0.00001;o.connect(g);g.connect(actx.destination);
      var t=actx.currentTime;o.start(t);o.stop(t+0.03);
      audioUnlocked=true;
    }
  }catch(e){}
}

// Unlock audio + speech on the very first user interaction anywhere on the
// page. Race crossing/lap sounds and TTS fire from WebSocket events (no
// gesture), so without this Android stays muted until a specific button is
// pressed. Also recover the context after backgrounding (screen lock).
(function(){
  function unlock(){ensureAudio();}
  ['pointerdown','touchstart','mousedown','keydown','click'].forEach(function(ev){
    document.addEventListener(ev,unlock,{capture:true,passive:true});
  });
  document.addEventListener('visibilitychange',function(){
    if(!document.hidden&&actx&&actx.state!=='running'){try{actx.resume();}catch(e){}}
    if(!document.hidden)speechBackFromSleep();
  });
})();
// RotorHazard's synthetic tones (its play_beep): a raw oscillator at full
// level for `ms`, then an exponential fade to silence over `fade` seconds
// (RotorHazard's default 1 s); that fade is the ringing tail.
// Volumes keep RotorHazard's balance: race tones (tone_volume 1.0) are
// twice the indicator beeps (indicator_beep_volume 0.5).
var TONE_VOL=0.6, BEEP_VOL=0.3;
function rhBeep(ms,freq,vol,wave,fade){
  if(!actx)return;
  if(actx.state!=='running'){try{actx.resume();}catch(e){}}
  if(fade==null)fade=1;
  var t=actx.currentTime,end=t+ms/1000;
  var o=actx.createOscillator(),g=actx.createGain();
  o.type=wave;o.frequency.value=freq;
  g.gain.setValueAtTime(vol,t);g.gain.setValueAtTime(vol,end);
  g.gain.exponentialRampToValueAtTime(0.00001,end+fade);
  o.connect(g);g.connect(actx.destination);
  o.start(t);o.stop(end+fade+0.02);
  o.onended=()=>{o.disconnect();g.disconnect();};
}
function rhBeepAt(at,ms,freq,vol,wave,fade){setTimeout(()=>rhBeep(ms,freq,vol,wave,fade),at);}
// Gate crossing pitch per channel: Ch1 440 Hz (A4) up in semitones to Ch8 659 Hz (E5).
var CH_TONES=[440,466.2,493.9,523.3,554.4,587.3,622.3,659.3];
function chTone(slot){return CH_TONES[slot]||CH_TONES[0];}

var sfx={
  // All as RotorHazard's synthetic tones.
  // Countdown: staging tone (triangle 440 Hz, 100 ms) each second, then the
  // start tone (triangle 880 Hz, 700 ms, 0.25 s fade) at go.
  count: ()=>{
    [0,1000,2000].forEach(at=>rhBeepAt(at,100,440,TONE_VOL,'triangle'));
    rhBeepAt(3000,700,880,TONE_VOL,'triangle',0.25);
  },
  // GO alone (a start without the countdown): the start tone.
  go: ()=>rhBeepAt(0,700,880,TONE_VOL,'triangle',0.25),
  // Stop: the countdown's 440 Hz falling an octave, A4 -> E4 -> A3
  // (triangle, 90 ms each, 150 ms apart; the last one rings out).
  stop: ()=>{
    rhBeepAt(0,90,440,TONE_VOL,'triangle',0.06);
    rhBeepAt(150,90,330,TONE_VOL,'triangle',0.06);
    rhBeepAt(300,90,220,TONE_VOL,'triangle',1);
  },
  // A pilot finishes: RotorHazard's winner tone (square 1200 / 1800 Hz x3).
  finish: ()=>{
    [[0,50,1200],[50,75,1800],[125,50,1200],[175,75,1800],[250,50,1200],[300,100,1800]]
      .forEach(n=>rhBeepAt(n[0],n[1],n[2],BEEP_VOL,'square'));
  },
  // Time-limited race over: a short fanfare (G4 C5 E5, then a long G5 and
  // the C6 above it), triangle like the other race tones.
  fanfare: ()=>{
    [[0,110,392],[130,110,523.3],[260,110,659.3],[390,500,784]]
      .forEach(n=>rhBeepAt(n[0],n[1],n[2],TONE_VOL,'triangle',0.15));
    rhBeepAt(390,500,1046.5,TONE_VOL*0.6,'triangle',0.6);
  },
  // Start delay call-out: one soft "pong" (sine C6, ringing out).
  chime: ()=>rhBeep(120,1046.5,TONE_VOL,'sine',1.2),
  // Countdown second without voice: a short 880 Hz tick.
  tick: ()=>rhBeep(60,880,TONE_VOL,'triangle',0.05),
  // Gate crossing, pitch per channel:
  // enter: square 25 ms, 1 s tail; exit: sawtooth 35 ms twice, 70 ms apart.
  enter: (slot)=>rhBeep(25,chTone(slot),BEEP_VOL,'square'),
  exit:  (slot)=>{rhBeep(35,chTone(slot),BEEP_VOL,'sawtooth',0.02);rhBeepAt(70,35,chTone(slot),BEEP_VOL,'sawtooth');}
};

// The fanfare before a tournament announcement (組み合わせの発表: 'all',
// ヒートの呼び出し: 'call'): a synth. Notes: [Hz, start s, length s, level];
// the last of a chord is its top note. 0 for the Hz: a drum.
var chimeEnabled=localStorage.getItem('chime')!=='0';
var CHIMES=(function(){
  var ch=(fs,at,len)=>fs.map((f,i)=>[f,at,len,i===fs.length-1?1:0.5]);
  return {
    all:{ms:2000,vol:0.29,n:[[523.25,0,.1,1],[523.25,.13,.1,1],[523.25,.26,.1,1]].concat(ch([466.16,587.33,698.46],.42,.24),
      ch([523.25,698.46,880],.7,.24),[[0,.98,.7,.9]],ch([523.25,659.25,783.99,1046.5],.98,1))},
    call:{ms:950,vol:0.27,n:[[523.25,0,.09,1],[523.25,.12,.09,1],[0,.26,.7,.9]].concat(ch([523.25,659.25,783.99,1046.5],.26,.65))}
  };
})();
var chimeOut=null;   // the one playing: {g (its volume), end}
function chimeStop(){
  var c=chimeOut;chimeOut=null;if(!c)return;
  try{c.g.gain.setTargetAtTime(0,actx.currentTime,0.02);setTimeout(()=>c.g.disconnect(),200);}catch(e){}
}
// Plays it; returns how long to wait (ms) before speaking, 0: not played.
function chimePlay(kind){
  chimeStop();
  if(!chimeEnabled)return 0;
  ensureAudio();if(!actx)return 0;
  try{
    var C=CHIMES[kind],t0=actx.currentTime+0.05,out=actx.createGain(),lp=actx.createBiquadFilter();
    out.gain.value=C.vol;out.connect(actx.destination);lp.type='lowpass';lp.frequency.value=4200;lp.connect(out);
    var osc=(type,f,t,len,peak,drum)=>{
      var o=actx.createOscillator(),g=actx.createGain();o.type=type;
      g.gain.setValueAtTime(0.0001,t);g.gain.linearRampToValueAtTime(peak,t+0.005);
      if(drum){o.frequency.setValueAtTime(f*1.35,t);o.frequency.exponentialRampToValueAtTime(f,t+0.07);g.gain.exponentialRampToValueAtTime(0.0005,t+len);}
      else{o.frequency.value=f;g.gain.setValueAtTime(peak,t+len-0.06);g.gain.linearRampToValueAtTime(0.0001,t+len);}
      o.connect(g);g.connect(drum?out:lp);o.start(t);o.stop(t+len+0.02);
      o.onended=()=>{o.disconnect();g.disconnect();};
    };
    C.n.forEach(n=>{var t=t0+n[1];
      if(!n[0])[[1,1.5],[1.5,.6],[1.98,.35],[2.44,.2]].forEach(p=>osc('sine',98*p[0],t,n[2]/Math.sqrt(p[0]),p[1]*n[3],true));
      else{[1,1.007,.993].forEach(r=>osc('sawtooth',n[0]*r,t,n[2],.36*n[3]));osc('sawtooth',n[0]/2,t,n[2],.2*n[3]);}
    });
    var me=chimeOut={g:out};
    setTimeout(()=>{if(chimeOut===me){chimeOut=null;out.disconnect();}},C.ms+1000);
    return C.ms+150;
  }catch(e){return 0;}
}
function setChime(on){
  chimeEnabled=!!on;try{localStorage.setItem('chime',on?'1':'0');}catch(e){}
  if(on)testChime();else chimeStop();
}
function testChime(){
  if(raceRunning){toast('⚠️ レース中は試聴できません');return;}
  var was=chimeEnabled;chimeEnabled=true;chimePlay('all');chimeEnabled=was;
}

// Waiting calls: {text, key, at, keepMs}.
var speechQ=[],speechBusy=false,speechWarmedUp=false;
var speechBusyAt=0,speechMisses=0;
var SPEECH_KEEP_MS=12000;   // a lap call older than this is old news
// The utterance the queue is saying now: {u, text, at, softMs, hardMs}. Kept here
// until it ends: an utterance nothing refers to can be dropped by the
// browser before it has been said (and its onend never comes).
var speechCur=null;
// The speech-engine workarounds below (resume a "paused" engine, the
// silent first utterance) are for iOS only: Chrome on a
// PC can report paused just as an utterance starts and restarts it on
// resume(), so レディ was said twice there.
var IS_IOS=/iPhone|iPad|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);

// The queue's one watchdog. iOS Safari often never fires onend, so the end
// of the current utterance is also taken from the engine going quiet, and
// an utterance that hangs is cancelled after hardMs. It only ever acts on
// the current utterance: timers kept per utterance outlived theirs on iOS
// (no onend) and cancelled whichever call was being said 5 s later, so
// lap calls went missing.
setInterval(()=>{
  if(typeof speechSynthesis==='undefined')return;
  var c=speechCur;
  if(!c){
    // Marked busy with nothing being said (a step lost while the page was
    // asleep), or calls left waiting: go on, or it stays silent for good.
    if(speechBusy?Date.now()-speechBusyAt>1500:speechQ.length){speechBusy=false;nextSpeech();}
    return;
  }
  var el=Date.now()-c.at;
  // After a long session the engine can take a call and never start it (each
  // one then took 6 s to give up, and those behind it were dropped). Reset it
  // and say the same call again, once.
  if(!c.started&&!IS_IOS&&el>4000)speechReset(c);
  else if(el>c.hardMs)speechDone(c,true);
  else if(el>c.softMs&&!speechSynthesis.speaking&&!speechSynthesis.pending){
    // iPhone: call after call going quiet without having started. Only a
    // tap can unlock speech again there: the next one does.
    if(!c.started&&++speechMisses>=3){speechMisses=0;if(IS_IOS)speechWarmedUp=false;speechDone(c,true);return;}
    speechDone(c,false);
  }
},200);
function speechReset(c){
  speechCur=null;speechBusy=true;speechBusyAt=Date.now();
  try{speechSynthesis.cancel();speechSynthesis.resume();}catch(e){}
  if(!c.again)speechQ.unshift({text:c.text,key:c.key,at:c.asked,keepMs:c.keepMs,again:true});
  setTimeout(()=>{if(!speechCur){speechBusy=false;nextSpeech();}},300);
}
// No keep-alive (pause() + resume() on a long utterance) and no resume()
// while something is being said: iOS, after a long session, can report
// "paused" or "speaking" wrongly, and resume() then says the current
// utterance again from the start over the one still playing (an echo, or
// a lap time said twice). An utterance that hangs is cancelled by the
// watchdog above instead. resume() only when the engine is quiet: see
// speechUnpause.
function speechUnpause(){
  if(IS_IOS&&speechSynthesis.paused&&!speechSynthesis.speaking&&!speechSynthesis.pending){try{speechSynthesis.resume();}catch(e){}}
}
// Back on screen (the phone was locked, another app or tab was in front).
// iOS's engine is often stuck by then: speak() is accepted and nothing is
// heard. Clear it, drop the calls that piled up meanwhile (they are old
// news), and let the next tap unlock speech again.
var hiddenAt=0;
document.addEventListener('visibilitychange',function(){if(document.hidden)hiddenAt=Date.now();});
function speechBackFromSleep(){
  if(typeof speechSynthesis==='undefined')return;
  var away=hiddenAt?Date.now()-hiddenAt:0;hiddenAt=0;
  if(!IS_IOS&&away<3000)return;   // a quick look elsewhere on a PC: leave it
  chimeStop();
  speechQ=[];speechCur=null;speechBusy=false;
  try{speechSynthesis.cancel();}catch(e){}
  if(IS_IOS)speechWarmedUp=false;
}
var cachedJaVoice=null;
var voiceObj=null,voiceObjAt=0;   // looked up in the list again every minute (it is long on a phone)

// The Japanese voice to speak with. A voice that is not on the device (an
// online voice such as Chrome's "Google 日本語", or an iPhone voice that was
// never downloaded) says nothing at a field with no internet, so the voice
// picked in Settings is used if set, else a voice built into the device:
// the usual system voices by name first (Kyoko on iPhone / Mac, Haruka /
// Ayumi on Windows, ...), then the device's default, then any local one.
// With none of those, the online Japanese voice (the same one every time).
var BUILTIN_JA=['Kyoko','Otoya','Haruka','Ayumi','Ichiro','Sayaka','Nanami','Keita'];
function jaVoices(){
  if(typeof speechSynthesis==='undefined')return [];
  return speechSynthesis.getVoices().filter(v=>v.lang&&v.lang.replace('_','-').toLowerCase().startsWith('ja'));
}
function pickJaVoice(){
  var vs=jaVoices();if(!vs.length)return null;
  var want='';try{want=localStorage.getItem('voiceName')||'';}catch(e){}
  if(want){var c=vs.find(v=>v.name===want);if(c)return c;}
  var local=vs.filter(v=>v.localService!==false);
  for(var i=0;i<BUILTIN_JA.length;i++){
    var b=local.find(v=>v.name.indexOf(BUILTIN_JA[i])>=0&&!/enhanced|premium|拡張/i.test(v.name));
    if(b)return b;
  }
  // No built-in Japanese voice: still always the same one (an online voice,
  // which needs internet), rather than letting the browser choose per call.
  return local.find(v=>v.default)||local[0]||vs.find(v=>v.default)||vs[0];
}
// Every utterance gets the same voice. Without one, iPhone guesses the
// language of each sentence, and a call that starts with a pilot's name in
// letters ("Yana、1周…") was read by an English voice: the voice changed
// from pilot to pilot. The voice list can still be empty when the page
// opens (and iPhone may never fire voiceschanged), so a miss is not
// remembered: the next call looks again. The voice is kept by name and
// looked up in the current list each time (an old voice object can stop
// working after the list is reloaded).
function getJaVoice(){
  if(voiceObj&&cachedJaVoice&&Date.now()-voiceObjAt<60000)return voiceObj;
  voiceObj=findJaVoice();voiceObjAt=Date.now();
  return voiceObj;
}
function findJaVoice(){
  var vs=jaVoices();
  if(cachedJaVoice){
    var keep=vs.find(v=>v.name===cachedJaVoice);
    if(keep)return keep;
  }
  var v=pickJaVoice();
  cachedJaVoice=v?v.name:null;
  return v;
}
if(typeof speechSynthesis!=='undefined'&&'onvoiceschanged' in speechSynthesis){
  speechSynthesis.onvoiceschanged=function(){cachedJaVoice=null;renderVoiceInfo();};
}
// Settings: the voice list and which one speaks.
function renderVoiceInfo(){
  var sel=document.getElementById('voiceSelect'),info=document.getElementById('voiceInfo');
  if(!sel||!info)return;
  if(typeof speechSynthesis==='undefined'){
    sel.innerHTML='<option>（このブラウザは読み上げに対応していません）</option>';sel.disabled=true;
    info.textContent=inCaptiveSheet()?'⚠ 簡易ブラウザで開いています。Safari で http://'+location.host+' を開いてください':'⚠ このブラウザでは読み上げできません（通過音などの効果音は鳴ります）';
    return;
  }
  var vs=jaVoices(),want='';try{want=localStorage.getItem('voiceName')||'';}catch(e){}
  var h='<option value="">自動（端末内蔵の声を優先）</option>';
  vs.forEach(v=>{h+='<option value="'+esc(v.name)+'"'+(v.name===want?' selected':'')+'>'+esc(v.name)+(v.localService===false?'（ネット必要）':'（端末内蔵）')+'</option>';});
  sel.innerHTML=h;sel.disabled=false;
  var v=getJaVoice();
  if(!vs.length)info.textContent='日本語の声が見つかりません。端末の言語・読み上げの設定で日本語の音声を追加してください';
  else if(!v)info.textContent='⚠ 端末内蔵の日本語の声がありません。インターネットがない場所では読み上げられない場合があります';
  else info.textContent='使用中の声：'+v.name+(v.localService===false?'（⚠ インターネットが必要。ネットのない場所では読み上げられません）':'（端末内蔵・ネット不要）');
}
function selectVoice(name){
  try{if(name)localStorage.setItem('voiceName',name);else localStorage.removeItem('voiceName');}catch(e){}
  cachedJaVoice=null;renderVoiceInfo();testVoice();
}
// iPhone opens the timer's page in its captive-portal sheet when it joins
// the timer's WiFi. That sheet can't speak: open it in Safari instead.
function inCaptiveSheet(){
  var ua=navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua)&&!/Safari\//.test(ua);
}

// Say "レディ" when Start is pressed, then call `then` (the countdown) once
// it has been said. iOS Safari only lets speech start from a user gesture;
// the lap calls come later from WebSocket messages, so this first utterance
// (inside the button press) also unlocks speech for the race.
// With voice off (or beeps only) `then` runs at once. iOS often never fires
// onend, so the end is also taken from speechSynthesis.speaking going false,
// and after 2.5 s at the latest the countdown starts anyway.
// iOS Safari speaks only after the page has spoken inside a tap: the Start
// tap does that (silently), so "レディ" from race_ready is heard.
function warmSpeech(){
  if(!IS_IOS||speechWarmedUp||typeof speechSynthesis==='undefined')return;
  if(speechCur||speechSynthesis.speaking)return;   // speaking already: unlocked
  try{
    // A real (silent) word: iOS doesn't count an empty utterance.
    var u=new SpeechSynthesisUtterance('あ');u.lang='ja-JP';u.volume=0;u.rate=2;
    var v=getJaVoice();if(v)u.voice=v;
    speechSynthesis.speak(u);speechWarmedUp=true;
  }catch(e){}
}
var readyUtter=null;
function announceStart(then){
  var go=then||function(){};
  chimeStop();
  if(typeof speechSynthesis==='undefined'||!voiceEnabled||announceMode==='none'||announceMode==='beep'){go();return;}
  speechWarmedUp=true;
  var done=false,started=performance.now(),poll=null,cap=null;
  function finish(){if(done)return;done=true;clearInterval(poll);clearTimeout(cap);go();}
  try{
    speechQ=[];   // the last race's calls still waiting
    var u=readyUtter=new SpeechSynthesisUtterance('レディ');   // kept, or the browser may drop it unsaid
    u.lang='ja-JP';u.rate=speechRate;
    var jaVoice=getJaVoice();if(jaVoice)u.voice=jaVoice;
    u.onend=finish;u.onerror=finish;
    speechUnpause();
    speechSynthesis.speak(u);
  }catch(e){finish();return;}
  poll=setInterval(()=>{if(performance.now()-started>400&&!speechSynthesis.speaking)finish();},100);
  cap=setTimeout(finish,2500);
}

// Voice-only. Callers play the lap/crossing beep themselves, so an audio
// cue always fires even when voice is off or the browser drops the utterance.
// Time-critical callout (the timed race's countdown): said now, ahead of
// queued lap calls, and cutting off one still being said. Without voice,
// a tick instead.
function sayNow(text){
  if(!voiceEnabled||announceMode==='none'||announceMode==='beep'||typeof speechSynthesis==='undefined'){
    ensureAudio();sfx.tick();return;
  }
  sayLines([text]);
}
// Said now, line after line, in place of whatever was waiting or being said
// (the countdown, a tournament heat called). No keepMs: never too old.
// chime: 'all' / 'call', the fanfare first (none during a race).
var sayWait=0;
function sayLines(lines,key,chime){
  clearTimeout(sayWait);
  speechQ=lines.map(t=>({text:t,key:key,at:Date.now()}));
  var busy=speechCur||speechSynthesis.speaking||speechSynthesis.pending;
  // On iPhone the tap's silent word (warmSpeech) may still be going: the
  // fanfare covers it, so let it end.
  var quiet=IS_IOS&&!speechCur;
  speechCur=null;speechBusy=false;
  var wait=chime&&!raceRunning?chimePlay(chime):(chimeStop(),0);
  if(!busy&&!wait){nextSpeech();return;}
  if(busy&&!(wait&&quiet))try{speechSynthesis.cancel();}catch(e){}
  // Safari drops a speak() made in the same moment as cancel().
  // (speechBusyAt ahead: the watchdog leaves the fanfare alone)
  speechBusy=true;speechBusyAt=Date.now()+wait;
  sayWait=setTimeout(()=>{if(!speechCur){speechBusy=false;nextSpeech();}},wait||(IS_IOS?80:0));
}
// Lines said with this key: some still to come? / stop them.
function sayingLines(key){return !!(speechCur&&speechCur.key===key)||speechQ.some(q=>q.key===key);}
function stopLines(key){
  if(chimeOut&&sayingLines(key)&&!speechCur){chimeStop();clearTimeout(sayWait);speechBusy=false;}   // still in the fanfare
  speechQ=speechQ.filter(q=>q.key!==key);
  var c=speechCur;if(c&&c.key===key){c.again=true;speechDone(c,true);}
}
// key: a waiting call with the same key is replaced (a pilot's lap still
// waiting when their next one comes). When calls come faster than they can
// be said, the oldest go: the new ones used to be dropped, and what was
// heard ran half a minute behind.
function speak(text,key,keepMs){
  if(!voiceEnabled||announceMode==='none'||announceMode==='beep')return;
  if(typeof speechSynthesis==='undefined')return;
  // The same call twice in a row (one lap reaching this page twice): once.
  if((speechCur&&speechCur.text===text)||speechQ.some(q=>q.text===text))return;
  if(key)speechQ=speechQ.filter(q=>q.key!==key);
  speechQ.push({text:text,key:key,at:Date.now(),keepMs:keepMs||SPEECH_KEEP_MS});
  // (a heat being called stays whole)
  if(speechQ.length>8){var i=speechQ.findIndex(q=>q.keepMs);speechQ.splice(i,1);}
  if(!speechBusy)nextSpeech();
}
// The current utterance c is over (ended, failed, went quiet or hung).
function speechDone(c,cancel){
  if(speechCur!==c)return;   // an older utterance: not the queue's business
  speechCur=null;speechBusyAt=Date.now();
  if(cancel){try{speechSynthesis.cancel();}catch(e){}}
  setTimeout(()=>{if(!speechCur){speechBusy=false;nextSpeech();}},cancel&&IS_IOS?80:60);
}
function nextSpeech(){
  if(speechCur)return;
  while(speechQ.length&&speechQ[0].keepMs&&Date.now()-speechQ[0].at>speechQ[0].keepMs)speechQ.shift();
  if(!speechQ.length){speechBusy=false;return;}
  speechBusy=true;speechBusyAt=Date.now();
  var q=speechQ.shift(),text=q.text;
  var u=new SpeechSynthesisUtterance(text);
  u.lang='ja-JP';u.rate=speechRate;
  var jaVoice=getJaVoice();
  if(jaVoice)u.voice=jaVoice;
  // softMs: from then on the engine going quiet counts as the end (iOS
  // often never fires onend). hardMs: still "speaking" then, it hangs:
  // cancel and go on.
  var rate=Math.max(0.5,speechRate);
  var estMs=Math.max(900,text.length*200/rate);
  var c={u:u,text:text,key:q.key,asked:q.at,keepMs:q.keepMs,again:q.again,started:false,at:Date.now(),softMs:800,hardMs:Math.max(6000,estMs*2.5)};
  speechCur=c;
  u.onstart=()=>{c.started=true;speechMisses=0;};
  u.onend=()=>speechDone(c,false);
  u.onerror=()=>speechDone(c,false);
  try{
    speechUnpause();
    speechSynthesis.speak(u);
  }catch(e){speechDone(c,false);}
}
function getSpokenName(p){return (p.yomi&&p.yomi!=='')?p.yomi:p.name;}
function buildSpeech(p,lapCount,lapMs){
  var spokenName=getSpokenName(p);
  var s=Math.floor(lapMs/1000),ms=Math.floor((lapMs%1000)/100);
  var m=Math.floor(s/60);s=s%60;
  var tStr=m>0?m+'分'+s+'秒'+ms:s+'秒'+ms;
  if(announceMode==='lap_laptime'){var lapLabel=lapMode==='immediate'?lapCount+'周':(lapCount===1?'ホールショット':(lapCount-1)+'周');return spokenName+'、'+lapLabel+'、'+tStr;}
  return spokenName+'、'+tStr;
}
// 音声テスト (race tab) / テスト (settings): the gate tone, then a sample
// call when voice is on. Also unlocks sound for this browser.
function testVoice(){
  ensureAudio();sfx.exit(0);
  if(typeof speechSynthesis==='undefined')return;
  if(!voiceEnabled||announceMode==='none'){toast('🔇 音声はOFFです（設定タブで切替）');return;}
  if(announceMode!=='beep'){
    speechWarmedUp=true;
    var u=new SpeechSynthesisUtterance('テスト、1分23秒4');u.lang='ja-JP';u.rate=speechRate;
    var jaVoice=getJaVoice();
    if(jaVoice)u.voice=jaVoice;
    speechSynthesis.speak(u);
  }
}
function toggleVoice(){
  ensureAudio();
  voiceEnabled=!voiceEnabled;
  localStorage.setItem('voice',voiceEnabled?'1':'0');
  refreshVoiceBtns();
  // Audible confirmation on enable doubles as the iOS Safari TTS unlock
  // (matches the proven PhobosLT_4ch pattern). Cancel anything pending
  // when disabling.
  if(typeof speechSynthesis==='undefined')return;
  if(voiceEnabled){
    try{
      var u=new SpeechSynthesisUtterance('音声オン');
      u.lang='ja-JP';u.rate=speechRate;u.volume=0.5;
      var jaVoice=getJaVoice();if(jaVoice)u.voice=jaVoice;
      speechSynthesis.speak(u);
      speechWarmedUp=true;
    }catch(e){}
  }else{
    chimeStop();
    try{speechSynthesis.cancel();}catch(e){}
    speechQ=[];speechCur=null;speechBusy=false;
  }
}
function refreshVoiceBtns(){
  ['voiceToggle2'].forEach(id=>{
    var el=document.getElementById(id);if(!el)return;
    el.checked=voiceEnabled;
  });
  var c=document.getElementById('chimeToggle');if(c)c.checked=chimeEnabled;
}

// Browsers only allow sound after a tap or key press on the page. Unlock it
// on the first one, so a start or stop from the race director or another
// browser is heard even when this one never pressed a race button.
// Speech too (iOS speaks only after the page has spoken inside a tap).
// Kept for every tap: speech is unlocked again after the phone slept.
['pointerdown','keydown'].forEach(ev=>document.addEventListener(ev,function(){
  ensureAudio();warmSpeech();
},true));
// Opened in the iPhone's captive-portal sheet: say how to get speech.
if(inCaptiveSheet())setTimeout(()=>{if(typeof toast==='function')toast('⚠ 簡易ブラウザでは読み上げできません。Safari で http://'+location.host+' を開いてください',8000);},1500);
