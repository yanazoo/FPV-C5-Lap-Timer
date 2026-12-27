'use strict';

var charts={};
var chartDirty=Array(N).fill(false);

// Runs via rAF while the calib tab is open (calibLoopsStart() from
// switchTab), drawing only what changed. Off the tab it stops: a loop at the
// screen's rate on every tab kept phones busy for nothing.
var chartRaf=0;
function chartLoop(){
  chartRaf=0;
  if(activeTab!=='calib')return;
  chartRaf=requestAnimationFrame(chartLoop);
  for(var i=0;i<N;i++){
    if(chartDirty[i]&&charts[i]){drawChart(i);if(zoomId===i)drawZoom();chartDirty[i]=false;}
  }
}
function calibLoopsStart(){
  if(!chartRaf)chartRaf=requestAnimationFrame(chartLoop);
  if(!micRaf)micRaf=requestAnimationFrame(micLoop);
}

function buildCalibCards(){
  calibKey=slotsKey();
  var g=document.getElementById('calibGrid');g.innerHTML='';
  slots.forEach(function(p){
    var d=document.createElement('div');d.className='calib-card';
    d.innerHTML=
      '<div class="calib-header '+PCLS[p.id]+'" onclick="openCalibZoom('+p.id+')" title="タップで拡大して調整" style="cursor:pointer">'
        +'<span id="calName'+p.id+'">'+esc(p.name==='---'?'Ch'+(p.id+1):p.name)+' <span class="calib-zoom-hint">🔍</span></span>'
        +'<span class="rssi-live-badge">'+(p.freq?esc(freqLabel(p.freq))+' ｜ ':'')+'RSSI: <strong id="calRssi'+p.id+'">---</strong></span>'
      +'</div>'
      +'<canvas id="calCanvas'+p.id+'"></canvas>'
      +'<div class="calib-sliders">'
        +'<div class="config-row"><label>Enter（入）</label>'
          +'<div class="slider-num">'
            +'<input type="range" id="calEnter'+p.id+'" min="0" max="1023" step="1" value="'+p.enterRssi+'" oninput="syncCalib('+p.id+',\'enter\')">'
            +'<input type="number" id="calEnterN'+p.id+'" min="0" max="1023" step="1" value="'+p.enterRssi+'" onchange="syncCalibN('+p.id+',\'enter\')">'
            +'<span class="unit"></span>'
          +'</div></div>'
        +'<div class="config-row"><label>Exit（出）</label>'
          +'<div class="slider-num">'
            +'<input type="range" id="calExit'+p.id+'" min="0" max="1023" step="1" value="'+p.exitRssi+'" oninput="syncCalib('+p.id+',\'exit\')">'
            +'<input type="number" id="calExitN'+p.id+'" min="0" max="1023" step="1" value="'+p.exitRssi+'" onchange="syncCalibN('+p.id+',\'exit\')">'
            +'<span class="unit"></span>'
          +'</div></div>'
      +'</div>';
    g.appendChild(d);
    p.calRssiEl=null;
    setTimeout(()=>initChart(p.id),0);
  });
}

function initChart(id){
  var cv=document.getElementById('calCanvas'+id);if(!cv)return;
  cv.width = cv.offsetWidth || cv.parentElement.offsetWidth || 300;
  cv.height = 130;
  var col=getComputedStyle(document.documentElement).getPropertyValue('--p'+id).trim();
  var o=charts[id],ri=slots[id].rosterIdx;if(o&&o.ri!==ri)o=null;   // the same pilot: the waveform stays
  charts[id]={cv,ctx:cv.getContext('2d'),data:o?o.data:new Float32Array(200),cross:o?o.cross:new Uint8Array(200),col:col,ri:ri};
  drawChart(id);
}

function pushChart(id,rssi,crossing){
  var c=charts[id];if(!c)return;
  c.data.copyWithin(0,1);c.data[199]=rssi;c.cross.copyWithin(0,1);c.cross[199]=crossing?1:0;
  chartDirty[id]=true;
}

function calcChartRange(id){
  var c=charts[id];var p=slots[id];
  var hasData=false;var dMin=0;var dMax=0;
  for(var i=0;i<200;i++){
    if(c.data[i]>0){
      if(!hasData||c.data[i]<dMin)dMin=c.data[i];
      if(!hasData||c.data[i]>dMax)dMax=c.data[i];
      hasData=true;
    }
  }
  var allVals=hasData?[dMin,dMax,p.enterRssi,p.exitRssi]:[p.enterRssi,p.exitRssi];
  var yMin=Math.max(0,Math.min.apply(null,allVals)-40);
  var yMax=Math.min(RSSI_MAX,Math.max.apply(null,allVals)+40);
  if(yMax-yMin<160){var mid=(yMax+yMin)/2;yMin=mid-80;yMax=mid+80;}
  return {yMin,yMax};
}

function drawChart(id){
  var c=charts[id];if(!c)return;
  drawChartOn(id,c.cv,c.ctx,9);
}
// One pilot's chart on any canvas (the card's, or the close-up's with a
// bigger font for the scale).
function drawChartOn(id,cv,ctx,fontPx){
  var c=charts[id];
  var w=cv.width,h=cv.height,p=slots[id];
  var range=calcChartRange(id);
  var yMin=range.yMin,yMax=range.yMax,rng=yMax-yMin;
  var toY=function(v){return h-((Math.max(yMin,Math.min(yMax,v))-yMin)/rng)*h;};
  var dx=w/200;
  var col=c.col||(c.col=getComputedStyle(document.documentElement).getPropertyValue('--p'+id).trim());
  ctx.fillStyle='#0d1117';ctx.fillRect(0,0,w,h);
  ctx.fillStyle=col+'22';
  for(var i=0;i<200;i++)if(c.cross[i])ctx.fillRect(i*dx,0,dx+1,h);
  ctx.strokeStyle='#1e2530';ctx.lineWidth=1;ctx.setLineDash([]);
  var tickStart=Math.ceil(yMin/100)*100;
  for(var db=tickStart;db<=yMax;db+=100){
    var ty=toY(db);
    ctx.beginPath();ctx.moveTo(0,ty);ctx.lineTo(w,ty);ctx.stroke();
    ctx.fillStyle='#555';ctx.font=fontPx+'px monospace';ctx.fillText(String(db),2,ty-2);
  }
  // Thresholds: solid colours, 2 px dashes, so they stand out from the trace.
  ctx.setLineDash([6,4]);ctx.lineWidth=2;
  ctx.strokeStyle='#3fb950';ctx.beginPath();ctx.moveTo(0,toY(p.enterRssi));ctx.lineTo(w,toY(p.enterRssi));ctx.stroke();
  ctx.strokeStyle='#f85149';ctx.beginPath();ctx.moveTo(0,toY(p.exitRssi));ctx.lineTo(w,toY(p.exitRssi));ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath();
  for(var j=0;j<200;j++){var x=j*dx,y=toY(c.data[j]);j===0?ctx.moveTo(x,y):ctx.lineTo(x,y);}
  ctx.lineTo(w,h);ctx.lineTo(0,h);ctx.closePath();
  ctx.fillStyle=col+'28';ctx.fill();
  ctx.strokeStyle=col;ctx.lineWidth=fontPx>9?2:1.5;ctx.beginPath();
  for(var j=0;j<200;j++){var x=j*dx,y=toY(c.data[j]);j===0?ctx.moveTo(x,y):ctx.lineTo(x,y);}
  ctx.stroke();
  if(fontPx>9){   // close-up: the two values next to their lines
    ctx.font='bold '+fontPx+'px monospace';
    ctx.fillStyle='#3fb950';ctx.fillText('入 '+p.enterRssi,w-90,toY(p.enterRssi)-6);
    ctx.fillStyle='#f85149';ctx.fillText('出 '+p.exitRssi,w-90,toY(p.exitRssi)+fontPx+4);
  }
  return {toY:toY,yMin:yMin,yMax:yMax};
}

// ── Close-up of one pilot (tap the name on a card) ────────────────────────
// A big chart and big controls; the green / red lines can be dragged on the
// chart. Changes go through the same path as the card's sliders.
var zoomId=-1,zoomMap=null,zoomDrag=null;
function openCalibZoom(id){
  var p=slots[id];if(!p||!charts[id])return;
  zoomId=id;
  bindZoom();
  var m=document.getElementById('calibZoom');
  document.getElementById('czName').textContent=p.name==='---'?'Ch'+(id+1):p.name;
  document.getElementById('czName').className='cz-name '+PCLS[id];
  document.getElementById('czFreq').textContent=p.freq?freqLabel(p.freq):'';
  m.style.display='flex';
  var cv=document.getElementById('czCanvas');
  cv.width=cv.offsetWidth||window.innerWidth-32;
  cv.height=Math.max(220,Math.min(480,Math.round(window.innerHeight*0.45)));
  showZoomValues();drawZoom();
}
function closeCalibZoom(){zoomId=-1;zoomDrag=null;document.getElementById('calibZoom').style.display='none';}
function showZoomValues(){
  var p=slots[zoomId];if(!p)return;
  ['enter','exit'].forEach(function(w){
    var v=p[w+'Rssi'];
    document.getElementById('cz'+cap(w)).value=v;document.getElementById('cz'+cap(w)+'N').value=v;
  });
}
function drawZoom(){
  if(zoomId<0)return;
  var cv=document.getElementById('czCanvas'),c=charts[zoomId];if(!cv||!c)return;
  zoomMap=drawChartOn(zoomId,cv,cv.getContext('2d'),13);
  // Live value, and the peak / floor seen in the chart (about 20 s).
  var p=slots[zoomId],hi=0,lo=0;
  for(var i=0;i<200;i++){var v=c.data[i];if(v>0){if(v>hi)hi=v;if(!lo||v<lo)lo=v;}}
  document.getElementById('czRssi').textContent=p.rssiSignal?p.rssi:'---';
  document.getElementById('czPeak').textContent=hi||'---';
  document.getElementById('czFloor').textContent=lo||'---';
}
// Set Enter / Exit from the close-up: the card's controls follow and the
// value is saved like a slider move.
function setZoomValue(which,v){
  var id=zoomId,p=slots[id];if(!p)return;
  v=Math.max(0,Math.min(RSSI_MAX,Math.round(v)));
  p[which+'Rssi']=v;
  syncCalibSliders(id,p.enterRssi,p.exitRssi);
  showZoomValues();drawChart(id);drawZoom();
  scheduleCalibSave(id);
}
function zoomStep(which,d){var p=slots[zoomId];if(p)setZoomValue(which,p[which+'Rssi']+d);}
function zoomSlider(which){setZoomValue(which,parseInt(document.getElementById('cz'+cap(which)).value,10));}
function zoomNumber(which){
  var v=parseInt(document.getElementById('cz'+cap(which)+'N').value,10);
  if(isNaN(v)){showZoomValues();return;}
  setZoomValue(which,v);
}
// Drag a line on the chart: the one nearest the finger (within 28 px).
function zoomY(e){var cv=document.getElementById('czCanvas'),r=cv.getBoundingClientRect();return (e.clientY-r.top)*cv.height/r.height;}
function zoomValueAt(y){var cv=document.getElementById('czCanvas'),m=zoomMap;return m.yMin+(cv.height-y)/cv.height*(m.yMax-m.yMin);}
// Bound the first time the close-up opens (the page's scripts may run after
// DOMContentLoaded).
var zoomBound=false;
function bindZoom(){
  if(zoomBound)return;
  var cv=document.getElementById('czCanvas');if(!cv)return;
  zoomBound=true;
  cv.addEventListener('pointerdown',function(e){
    if(zoomId<0||!zoomMap)return;
    var p=slots[zoomId],y=zoomY(e),dEn=Math.abs(zoomMap.toY(p.enterRssi)-y),dEx=Math.abs(zoomMap.toY(p.exitRssi)-y);
    if(Math.min(dEn,dEx)>28)return;
    zoomDrag=dEn<=dEx?'enter':'exit';
    // The range would follow the line being dragged; hold it still.
    zoomMap={toY:zoomMap.toY,yMin:zoomMap.yMin,yMax:zoomMap.yMax,held:true};
    cv.setPointerCapture(e.pointerId);e.preventDefault();
  });
  cv.addEventListener('pointermove',function(e){
    if(!zoomDrag)return;
    var held=zoomMap;setZoomValue(zoomDrag,zoomValueAt(zoomY(e)));zoomMap=held;e.preventDefault();
  });
  ['pointerup','pointercancel'].forEach(function(t){cv.addEventListener(t,function(){zoomDrag=null;drawZoom();});});
  document.addEventListener('keydown',function(e){if(e.key==='Escape'&&zoomId>=0)closeCalibZoom();});
}

function cap(s){return s.charAt(0).toUpperCase()+s.slice(1);}

function syncCalib(id,which){
  var v=parseInt(document.getElementById('cal'+cap(which)+id).value);
  document.getElementById('cal'+cap(which)+'N'+id).value=v;
  slots[id][which+'Rssi']=v;drawChart(id);
  scheduleCalibSave(id);
}
function syncCalibN(id,which){
  var el=document.getElementById('cal'+cap(which)+'N'+id);
  var v=Math.max(0,Math.min(RSSI_MAX,parseInt(el.value)||DEF_ENTER));
  el.value=v;document.getElementById('cal'+cap(which)+id).value=v;
  slots[id][which+'Rssi']=v;drawChart(id);
  scheduleCalibSave(id);
}

function scheduleCalibSave(slotId){
  if(calibSaveTimers[slotId])clearTimeout(calibSaveTimers[slotId]);
  calibSaveTimers[slotId]=setTimeout(()=>saveCalibConfig(slotId),800);
}

async function saveCalibConfig(slotId){
  var enter=parseInt(document.getElementById('calEnterN'+slotId).value);
  var exit_=parseInt(document.getElementById('calExitN'+slotId).value);
  if(enter<=exit_){toast('⚠️ Enter > Exit にしてください');return;}
  var ri=activeSlotsLocal[slotId];
  if(ri<0){toast('⚠️ このチャンネルにはパイロットがいないため、保存されません');return;}
  slots[slotId].enterRssi=enter;slots[slotId].exitRssi=exit_;
  try{
    var r=await fetch('/api/calib',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:ri,enter,exit:exit_})});
    if(r.ok){
      var rd=rosterById[ri];if(rd){rd.enter=enter;rd.exit=exit_;}
      // Unconditionally reflect the new thresholds in the pilot-info UI.
      renderRoster();
    }else toast('⚠️ 保存エラー');
  }catch(e){toast('⚠️ 接続エラー');}
}

function syncCalibSliders(id,enter,exit_){
  var eEl=document.getElementById('calEnter'+id),eN=document.getElementById('calEnterN'+id);
  var xEl=document.getElementById('calExit'+id),xN=document.getElementById('calExitN'+id);
  if(eEl)eEl.value=enter;if(eN)eN.value=enter;if(xEl)xEl.value=exit_;if(xN)xN.value=exit_;
}

// ── Microphone (Sense board): level graph and the two thresholds ─────────
// Same look as a pilot's chart: the level (0-100, 10 per second from the
// telemetry) over the last 20 s, the start threshold green, the false
// start one red.
var micChart=null,micDirty=false,micCfgLocal={start:false,falseStart:false,startCount:2,startNow:false,clapClear:false,startLvl:80,fsLvl:80,startHoldMs:100,fsHoldMs:100};
function initMicChart(){
  var cv=document.getElementById('micCanvas');if(!cv)return;
  cv.width=cv.offsetWidth||300;cv.height=150;
  micChart={cv:cv,ctx:cv.getContext('2d'),data:new Float32Array(200).fill(0)};
  drawMic();
}
function pushMic(lvl){
  if(!micChart)return;
  micChart.data.copyWithin(0,1);micChart.data[199]=lvl;micDirty=true;
  if(activeTab==='calib'){var n=document.getElementById('micNow');if(n)n.textContent=lvl;}
}
var micRaf=0;
function micLoop(){
  micRaf=0;
  if(activeTab!=='calib')return;
  micRaf=requestAnimationFrame(micLoop);
  if(!micDirty)return;
  micDirty=false;drawMic();
}
function drawMic(){
  var c=micChart;if(!c)return;
  var cv=c.cv;if(cv.offsetWidth&&cv.offsetWidth!==cv.width)cv.width=cv.offsetWidth;
  var ctx=c.ctx,w=cv.width,h=cv.height,toY=v=>h-(Math.max(0,Math.min(100,v))/100)*h,dx=w/200;
  ctx.fillStyle='#0d1117';ctx.fillRect(0,0,w,h);
  ctx.strokeStyle='#1e2530';ctx.lineWidth=1;ctx.setLineDash([]);
  for(var t=20;t<100;t+=20){var ty=toY(t);ctx.beginPath();ctx.moveTo(0,ty);ctx.lineTo(w,ty);ctx.stroke();
    ctx.fillStyle='#444';ctx.font='9px monospace';ctx.fillText(String(t),2,ty-2);}
  ctx.setLineDash([6,4]);ctx.lineWidth=2;
  ctx.strokeStyle=micCfgLocal.start?'#3fb950':'#3fb95099';ctx.beginPath();ctx.moveTo(0,toY(micCfgLocal.startLvl));ctx.lineTo(w,toY(micCfgLocal.startLvl));ctx.stroke();
  ctx.strokeStyle=micCfgLocal.falseStart?'#f85149':'#f8514999';ctx.beginPath();ctx.moveTo(0,toY(micCfgLocal.fsLvl));ctx.lineTo(w,toY(micCfgLocal.fsLvl));ctx.stroke();
  ctx.setLineDash([]);
  var col='#58a6ff';
  ctx.beginPath();for(var j=0;j<200;j++){var x=j*dx,y=toY(c.data[j]);j===0?ctx.moveTo(x,y):ctx.lineTo(x,y);}
  ctx.lineTo(w,h);ctx.lineTo(0,h);ctx.closePath();ctx.fillStyle=col+'28';ctx.fill();
  ctx.strokeStyle=col;ctx.lineWidth=1.5;ctx.beginPath();
  for(var k=0;k<200;k++){var x2=k*dx,y2=toY(c.data[k]);k===0?ctx.moveTo(x2,y2):ctx.lineTo(x2,y2);}
  ctx.stroke();
}
function showMicCfg(){
  var c=micCfgLocal,set=(id,v)=>{var e=document.getElementById(id);if(e)e.value=v;};
  var st=document.getElementById('micStart');if(st)st.checked=!!c.start;
  var fs=document.getElementById('micFs');if(fs)fs.checked=!!c.falseStart;
  var a=document.getElementById('micStartState');if(a)a.textContent=c.start?'ON':'OFF';
  var b=document.getElementById('micFsState');if(b)b.textContent=c.falseStart?'ON':'OFF';
  var cc=document.getElementById('micClapClear');if(cc)cc.checked=!!c.clapClear;
  var ccs=document.getElementById('micClapClearState');if(ccs)ccs.textContent=c.clapClear?'ON':'OFF';
  set('micStartCount',c.startCount);
  var sn=document.getElementById('micStartNow');if(sn)sn.checked=!!c.startNow;
  var sns=document.getElementById('micStartNowState');if(sns)sns.textContent=c.startNow?'ON（合図で即計測）':'OFF（待ち時間・カウントダウンあり）';
  set('micStartLvl',c.startLvl);set('micStartLvlN',c.startLvl);
  set('micFsLvl',c.fsLvl);set('micFsLvlN',c.fsLvl);
  set('micStartHold',String(c.startHoldMs));set('micFsHold',String(c.fsHoldMs));
  drawMic();
}
async function loadMic(){
  try{
    var r=await fetch('/api/mic');if(!r.ok)return;
    var d=await r.json();
    micCfgLocal={start:!!d.start,falseStart:!!d.falseStart,startCount:d.startCount||2,startNow:!!d.startNow,clapClear:!!d.clapClear,startLvl:d.startLvl,fsLvl:d.fsLvl,startHoldMs:d.startHoldMs,fsHoldMs:d.fsHoldMs};
    // Only with the Sense board's microphone: otherwise the section stays hidden.
    var sec=document.getElementById('micSection');if(sec)sec.style.display=d.ok?'':'none';
    if(!d.ok)return;
    if(!micChart)initMicChart();
    showMicCfg();
  }catch(e){}
}
function syncMic(w){
  var v=parseInt(document.getElementById('mic'+w+'Lvl').value,10);
  document.getElementById('mic'+w+'LvlN').value=v;
  micCfgLocal[w==='Start'?'startLvl':'fsLvl']=v;drawMic();saveMicSoon(800);
}
function syncMicN(w){
  var el=document.getElementById('mic'+w+'LvlN'),v=Math.max(0,Math.min(100,parseInt(el.value,10)||0));
  el.value=v;document.getElementById('mic'+w+'Lvl').value=v;
  micCfgLocal[w==='Start'?'startLvl':'fsLvl']=v;drawMic();saveMicSoon(0);
}
var micSaveT=null;
function saveMicSoon(ms){
  micCfgLocal.start=document.getElementById('micStart').checked;
  micCfgLocal.falseStart=document.getElementById('micFs').checked;
  micCfgLocal.clapClear=document.getElementById('micClapClear').checked;
  micCfgLocal.startNow=document.getElementById('micStartNow').checked;
  var cn=document.getElementById('micStartCount');
  micCfgLocal.startCount=Math.max(1,Math.min(9,parseInt(cn.value,10)||2));cn.value=micCfgLocal.startCount;
  micCfgLocal.startHoldMs=parseInt(document.getElementById('micStartHold').value,10)||100;
  micCfgLocal.fsHoldMs=parseInt(document.getElementById('micFsHold').value,10)||100;
  showMicCfg();
  clearTimeout(micSaveT);
  micSaveT=setTimeout(async()=>{
    try{
      var r=await fetch('/api/mic',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(micCfgLocal)});
      toast(r.ok?'✓ マイクの設定を保存しました':'⚠️ 保存エラー');
    }catch(e){toast('⚠️ 接続エラー');}
  },ms);
}
