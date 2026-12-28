'use strict';

// ── Tournament (life system) ────────────────────────────────────────────
// Every pilot has lives; losing a heat (not in the top "adv") costs one,
// at 0 the pilot is out. Lives 1 / 2 / 3 make single / double / triple
// elimination. Optional qualifying rounds seed the pilots first. Each main
// round puts pilots with the same lives together (by seed); when no more
// than one heat's worth are left, they fly the final.
// The browser runs it all; the timer keeps the state (/api/tour, LittleFS)
// so every browser sees it and it survives a restart. Pilots are kept by
// name (and their roster index at the time), so editing the roster doesn't
// mix them up.

var tour=null;          // the tournament, or null
var tourDraft=null;     // the create form's choices
var TOUR_RULES={laps:'周回数 → トータルタイム → ベストラップ',best:'最速ラップ',c3:'連続 3 周のベスト'};
// A heat: 3-10 laps, or the laps flown in 1-8 minutes, 1.5 too (keys "l<laps>" / "t<seconds>").
var TOUR_RACES=[3,4,5,6,7,8,9,10].map(n=>({k:'l'+n,t:n+' 周',laps:n}))
  .concat([1,1.5,2,3,4,5,6,7,8].map(m=>({k:'t'+m*60,t:(m===1.5?'1.5 分間（90 秒）':m+' 分間')+'の周回数',sec:m*60})));

// What a heat flies: the main event's (and the final's), or the qualifying's
// own (cfg.qrace; none: the same).
function tRaceOf(kind){var k=(kind==='qual'&&tour.cfg.qrace)||tour.cfg.race;return TOUR_RACES.find(x=>x.k===k)||TOUR_RACES[0];}
function tRaceTxt(){var m=tRaceOf('main'),q=tRaceOf('qual');return tour.cfg.quals&&q!==m?'予選 '+q.t+'／本戦 '+m.t:m.t;}

var PAGE_ID=1+Math.floor(Math.random()*4e9);   // this page, in the saves it makes
var tourRev=0;          // the timer's number for the version here
var tourSeq=0,tourSaving=0,tourLoading=false,tourAgain=false,tourTimer=0,tourFails=0,tourAt=-1e9;   // tourAt: last saved or read here
// tour_changed: read it, unless this page saved it. The pages spread over a
// second or so: all at once they took every connection the timer has, and
// the organiser's next save had to wait or failed. A heat taken in and the
// next one called are two saves in a row (d.more: another one follows): read
// once, after both.
function tourChanged(d){
  if(d.by===PAGE_ID||(d.rev&&d.rev===tourRev))return;
  clearTimeout(tourTimer);
  tourTimer=setTimeout(loadTour,(d.more?5000:0)+(isAuthed?300+Math.random()*500:500+Math.random()*1500));
}
// The tab opened: read it again, unless it was saved or read just now (after a
// round's last heat, while every other page reads it).
function tourOpened(){if(performance.now()-tourAt>5000)loadTour();}
async function loadTour(){
  if(tourLoading||tourSaving){tourAgain=true;return;}   // when that is done
  tourLoading=true;
  var seq=tourSeq,rev=0,d,got=false,busy=false;
  try{
    d=await fetchT('/api/tour',null,15000,r=>{busy=r.status===503;if(!r.ok)throw 0;rev=parseInt(r.headers.get('X-Rev'))||0;return r.json();});
    got=true;tourFails=0;
  }catch(e){}
  tourLoading=false;
  // Saved here since it was asked for: what came may be the version before
  // (its number says so). Taken all the same, the heat just called was
  // forgotten.
  if(got&&!tourSaving&&(seq===tourSeq||rev>=tourRev)){
    tour=d&&d.v?d:null;tourRev=rev;tourAt=performance.now();
    renderTour();renderTourBanner();
  }
  if(busy){   // enough others are reading it (http_routes.cpp): in turn
    tourAgain=false;clearTimeout(tourTimer);tourTimer=setTimeout(loadTour,500+Math.random()*1000);
  }else if(tourAgain){tourAgain=false;loadTour();}
  else if(!got&&tourFails++<4){clearTimeout(tourTimer);tourTimer=setTimeout(loadTour,1500*tourFails);}
}
// The timer keeps at most this much (tourstore::kMax). A tournament past it
// could not be saved at all, and stopped there: the lap by lap times of the
// oldest rounds are left out instead, a round at a time. Results, standings
// and the best laps stay.
var TOUR_MAX=512*1024;
function tourBody(){
  var b=JSON.stringify(tour||{}),n=0;
  var over=()=>new Blob([b]).size>TOUR_MAX;
  if(!tour||!over())return b;
  for(var r of tour.rounds){
    var had=false;
    r.heats.forEach(h=>(h.res||[]).forEach(x=>{if(x.lt&&x.lt.length){x.lt=[];had=true;}}));
    if(!had)continue;
    n++;b=JSON.stringify(tour);
    if(!over())break;
  }
  if(n)toast('📦 大会のデータが大きいため、古い '+n+' ラウンドのラップ明細を省いて保存します（結果はそのまま）',6000);
  return b;
}
// A save that fails on the way is tried again (the same whole tournament, so
// twice does no harm). Given up: back to what the timer has, or this page
// would go on with a result nobody else knows of.
async function saveTour(msg,more){
  // ?sd=: the timer's copy on the SD card, one file per tournament
  var sd=tour&&tour.created?'&sd=tourp_'+Math.floor(tour.created):'';
  // &base=: the version this one was made from. Refused (412) if another
  // organiser has saved since: theirs would be lost.
  var url='/api/tour?token='+encodeURIComponent(authToken||'')+'&by='+PAGE_ID+sd+(more?'&more=1':'')+'&base=';
  var why='⚠️ 接続エラー',ok=false,done=sayWaiting('⏳ 大会を保存しています…');
  tourSeq++;tourSaving++;
  for(var i=0;i<4&&!ok;i++){
    if(i)await new Promise(r=>setTimeout(r,600*i));
    try{
      var body=tourBody();   // as it is now: saved again meanwhile, an older one would undo that
      var st=await fetchT(url+tourRev,{method:'POST',headers:{'Content-Type':'application/json'},body:body},longTime(10000,body.length),
        async r=>{if(r.ok){var j=await r.json();if(j.rev>tourRev)tourRev=j.rev;}return r.status;});
      if(st===200)ok=true;
      else if(st===403){why='🔒 ログインし直してください';break;}
      else if(st===412){why='⚠️ ほかの端末で大会が変わったため、保存していません。最新の内容に読み直すので、確認してからもう一度操作してください';break;}
      else{why='⚠️ 大会の保存エラー';if(st===413)break;}
    }catch(e){why='⚠️ 接続エラー';}
  }
  tourSaving--;done();
  // This page doesn't read its own save back (tourChanged): show it here, or
  // the race tab's heat buttons don't come up for the heat just called.
  if(ok){
    tourAt=performance.now();renderTour();renderTourBanner();if(msg)toast(msg);
    if(tourAgain&&!tourLoading){tourAgain=false;loadTour();}   // asked for meanwhile
  }else{toast(why,why.length>40?8000:4000);clearTimeout(tourTimer);tourTimer=setTimeout(loadTour,300);}
  return ok;
}

// ── Pilots ───────────────────────────────────────────────────────────────
function tPil(id){return tour.pil[id]||{name:'?',freq:0};}
function tName(id){return tPil(id).name;}
// Its VTX now: the roster's (a pilot's radio can change it), else as it was
// when the tournament started.
function tFreq(id){var ri=tRoster(id),r=ri>=0?rosterById[ri]:null;return (r?r.freq:tPil(id).freq)||0;}
// Its roster index now (by name; the index it had if the name changed).
function tRoster(id){
  var p=tPil(id),r=rosterData.find(x=>x.name===p.name);
  if(r)return r.id;
  // renamed: the index it had, unless that is now someone else in the
  // tournament (a pilot deleted moves the ones after it)
  var o=rosterById[p.ri];
  if(!o||tour.pilots.some(x=>x!==id&&tPil(x).name===o.name))return -1;
  return p.ri;
}
function tDot(id){var i=tour.pilots.indexOf(id);return '<span class="res-dot" style="background:'+PCOLORS[(i<0?0:i)%PCOLORS.length]+'"></span>';}
// Handicap: the pilot starts the main event that many lives down.
function tHc(id){var n=tHcOf(id);return n?' <span class="tr-hc" title="ハンデ：ライフ −'+n+' でスタート">ハンデ −'+n+'</span>':'';}
// The VTX channel as the pilots set it (R5), or MHz when not in a band.
function tChan(f){if(!f)return '未設定';for(var b in BANDS){var i=BANDS[b].f.indexOf(f);if(i>=0)return b+(i+1);}return f+'';}
// A pilot's handicap, −1 … −(lives−1), each pilot's own (pil.h; 0 = none).
function tHcOf(id){return tPil(id).h|0;}
// Lives at the start of the main event (handicap: that many fewer).
function tStartLives(id){return Math.max(1,tour.cfg.lives-tHcOf(id));}
// "Taro −1、Ken −3"
function tHcList(){return tour.pilots.filter(id=>tHcOf(id)).map(id=>tName(id)+' −'+tHcOf(id));}
function tLife(n,max){var h='<span class="tr-life">';for(var i=0;i<max;i++)h+='<i'+(i<n?'':' class="off"')+'>●</i>';return h+'</span>';}

// ── Heats ────────────────────────────────────────────────────────────────
// ids split into heats of at most `size`, sizes within one of each other,
// seeds spread snake-wise; pilots on the same frequency kept apart where a
// swap with another heat allows it.
function tSplit(ids,size){
  var n=ids.length;if(!n)return [];
  var k=Math.max(1,Math.ceil(n/size)),hs=[];for(var i=0;i<k;i++)hs.push([]);
  ids.forEach((id,i)=>{var r=Math.floor(i/k),c=i%k;hs[r%2?k-1-c:c].push(id);});
  var fq=tFreq;
  for(var a=0;a<k;a++)for(var x=0;x<hs[a].length;x++){
    var f=fq(hs[a][x]);if(!f||hs[a].filter(y=>fq(y)===f).length<2)continue;
    swap:for(var b=0;b<k;b++){if(b===a)continue;
      for(var y=0;y<hs[b].length;y++){
        var g=fq(hs[b][y]);
        if(hs[b].some((z,j)=>j!==y&&fq(z)===f)||hs[a].some((z,j)=>j!==x&&g&&fq(z)===g))continue;
        var t=hs[a][x];hs[a][x]=hs[b][y];hs[b][y]=t;break swap;
      }}
  }
  return hs;
}
function tHeatAdv(h){return Math.min(tour.cfg.adv,h.pilots.length-1);}

// Pairing: 'rand' = shuffled each qualifying round; 'man' = registration
// order, then the heats not yet flown can be changed by hand (two pilots
// tapped swap places).
function tShuffle(a){a=a.slice();for(var i=a.length-1;i>0;i--){var j=Math.floor(Math.random()*(i+1)),t=a[i];a[i]=a[j];a[j]=t;}return a;}
// Qualifying round r: random, or registration order turned for each round
// so the heats mix.
function tQualRound(r){
  var ids=tour.pilots.slice(),off=(r*Math.max(1,Math.ceil(ids.length/tour.cfg.size)))%Math.max(1,ids.length);
  ids=tour.cfg.pair==='rand'?tShuffle(ids):ids.slice(off).concat(ids.slice(0,off));
  return {kind:'qual',no:r+1,heats:tSplit(ids,tour.cfg.size).map(p=>({pilots:p}))};
}
// The next main round, or the final.
function tMainRound(no){
  var alive=tour.seed.filter(id=>tour.lives[id]>0);
  // The final: one heat's worth left (after at least one round, so a small
  // field still flies an elimination round first).
  if(alive.length<=tour.cfg.size&&no>1)return {kind:'final',no:no,heats:[{pilots:alive}]};
  var byLife={};alive.forEach(id=>{(byLife[tour.lives[id]]=byLife[tour.lives[id]]||[]).push(id);});
  var groups=Object.keys(byLife).map(Number).sort((a,b)=>b-a).map(l=>byLife[l]);
  // a group of one can't race on its own: it joins the next group (or the last)
  for(var i=0;i<groups.length;i++)if(groups[i].length<2&&groups.length>1){
    if(i+1<groups.length){groups[i+1]=groups[i].concat(groups[i+1]);groups.splice(i,1);i--;}
    else{groups[i-1]=groups[i-1].concat(groups[i]);groups.splice(i,1);}
  }
  // a heat of one (3 pilots, 2 per heat): no race, a bye with the lives kept
  var heats=[];groups.forEach(g=>tSplit(g,tour.cfg.size).forEach(p=>heats.push(p.length<2?tBye(p):{pilots:p})));
  return {kind:'main',no:no,heats:heats};
}

function tBye(p){return {pilots:p,bye:true,res:p.map(id=>({id:id,laps:0,total:0,best:0,c3:0}))};}

// ── Results ──────────────────────────────────────────────────────────────
function tBest3(laps){var b=0;for(var i=0;i+2<laps.length;i++){var s=laps[i]+laps[i+1]+laps[i+2];if(!b||s<b)b=s;}return b;}
// Orders results (objects with laps, total, best, c3, and seed) by a rule.
function tSort(rows,rule){
  var seed=id=>{var i=tour.seed?tour.seed.indexOf(id):-1;return i<0?999:i;};
  // laps (more first), total time, best lap (a pilot with one first), seed
  var byLaps=(a,b)=>(b.laps-a.laps)||((a.laps?a.total:0)-(b.laps?b.total:0))
    ||((a.best?0:1)-(b.best?0:1))||((a.best||0)-(b.best||0))||(seed(a.id)-seed(b.id));
  var byKey=k=>(a,b)=>((a[k]?0:1)-(b[k]?0:1))||(a[k]-b[k])||byLaps(a,b);
  // last by a penalty: behind everyone, whatever they flew
  var cmp=(f)=>(a,b)=>((a.dq?1:0)-(b.dq?1:0))||f(a,b);
  return rows.slice().sort(cmp(rule==='best'?byKey('best'):rule==='c3'?byKey('c3'):byLaps));
}
// The heat just flown, from the race tab's cards.
function tReadHeat(h){
  return h.pilots.map(id=>{
    var ri=tRoster(id),p=slots.find(s=>s.rosterIdx===ri&&slotInUse(s));
    if(!p)return {id:id,laps:0,total:0,best:0,c3:0};
    var laps=(p.rows||[]).filter(r=>r.label!=='HS').map(r=>r.lapMs);
    return {id:id,laps:completedLaps(p),total:p.cumulative||0,best:p.bestLapMs||0,c3:tBest3(laps),lt:laps};
  });
}
// Seeds after qualifying: each pilot's best heat by the rule.
function tSeed(){
  var best={};
  tour.rounds.filter(r=>r.kind==='qual').forEach(r=>r.heats.forEach(h=>(h.res||[]).forEach(x=>{
    var b=best[x.id];if(!b){best[x.id]=x;return;}
    if(tSort([x,b],tour.cfg.rule)[0]===x)best[x.id]=x;
  })));
  var rows=tour.pilots.map(id=>best[id]||{id:id,laps:0,total:0,best:0,c3:0});
  tour.seedRes=best;
  // ties and pilots with no result keep the order they were entered in
  tour.seed=tSort(rows,tour.cfg.rule).map(r=>r.id);
}
function tStartMain(){
  if(!tour.seed)tour.seed=tour.pilots.slice();
  tour.lives={};tour.wins={};tour.losses={};tour.out={};
  tour.pilots.forEach(id=>{tour.lives[id]=tStartLives(id);tour.wins[id]=0;tour.losses[id]=0;});
  tour.stage='main';
  tour.rounds.push(tMainRound(1));
}
// After the last heat of a round: the next round, the main event or the end.
function tAdvance(){
  var r=tour.rounds[tour.rounds.length-1];
  if(r.heats.some(h=>!h.res))return;
  if(r.kind==='qual'){
    if(r.no<tour.cfg.quals){tour.rounds.push(tQualRound(r.no));return;}
    tSeed();tStartMain();return;
  }
  if(r.kind==='final'){tFinish(r.heats[0].res.map(x=>x.id));return;}
  var alive=tour.seed.filter(id=>tour.lives[id]>0);
  if(alive.length<=1){tFinish(alive);return;}
  tour.rounds.push(tMainRound(tour.rounds.filter(x=>x.kind!=='qual').length+1));
}
// The heat a pilot went out in: {r, h, hi, i (place), x (their row)}.
function tOutHeat(id){
  var o=tour.out[id];if(!o)return null;
  var r=tour.rounds[o-1];
  for(var hi=0;hi<r.heats.length;hi++){var h=r.heats[hi],i=(h.res||[]).findIndex(x=>x.id===id);if(i>=0)return {r:r,h:h,hi:hi,i:i,x:h.res[i]};}
  return null;
}
// Those who went out in the same round, by that heat's result: place, laps,
// total time, best lap (absent last), then seed.
function tOutRes(a,b){
  var A=tOutHeat(a),B=tOutHeat(b);
  if(!A||!B)return (A?0:1)-(B?0:1);
  var x=A.x,y=B.x;
  return ((x.abs?1:0)-(y.abs?1:0))||(A.i-B.i)||(y.laps-x.laps)||((x.laps?x.total:0)-(y.laps?y.total:0))
    ||((x.best?0:1)-(y.best?0:1))||((x.best||0)-(y.best||0));
}
function tOutCmp(a,b){return tOutRes(a,b)||(tour.seed.indexOf(a)-tour.seed.indexOf(b));}
// The final order: the final, then the others by when they went out
// (later first), then by the heat they went out in.
function tFinish(finalOrder){
  var rest=tour.seed.filter(id=>finalOrder.indexOf(id)<0);
  rest.sort((a,b)=>((tour.out[b]||0)-(tour.out[a]||0))||tOutCmp(a,b));
  tour.final=finalOrder.concat(rest);
  tour.stage='done';tour.cur=null;
}
// Why a pilot is in that place: their final result, or the round they went
// out in (and, when that ties, the wins and the seed), with that heat's laps.
var TOUR_ORDER='決勝の着順（周回数 → トータルタイム → ベストラップ）→ 敗退が遅い順 → 同じラウンドの敗退は、そのヒートの着順 → 周回数 → トータルタイム → ベストラップ';
function tWhy(id){
  var find=ri=>{var r=tour.rounds[ri];for(var hi=0;hi<r.heats.length;hi++){var h=r.heats[hi],i=(h.res||[]).findIndex(x=>x.id===id);if(i>=0)return {r:r,h:h,hi:hi,i:i,x:h.res[i]};}return null;};
  var res=(f,pre)=>{var x=f.x;return pre+(x.abs?'欠場':(f.h.bye||x.bye)?'不戦勝':(f.i+1)+' 位・'+x.laps+' 周'+(tPenTxt(x)?'（'+tPenTxt(x)+'）':'')+(x.laps?' '+fmt(x.total):'')+(x.best?'・最速 '+fmt(x.best):''));};
  var last=tour.rounds.length-1,o=tour.out[id];
  if(tour.rounds[last].kind==='final'&&!o){var f=find(last);if(f)return {t:res(f,'決勝 '),lt:f.x.lt||[],best:f.x.best};}
  if(!o)return {t:'最後まで残った（ライフ '+(tour.lives[id]||0)+'）',lt:[],best:0};
  var f=find(o-1),t=tRoundName(tour.rounds[o-1]).replace(/^R(\d+)$/,'ラウンド $1')+' で敗退';
  // all the same as someone's: the seed decided
  if(tour.seed.some(x=>x!==id&&tour.out[x]===o&&!tOutRes(x,id)))t+='・シード '+(tour.seed.indexOf(id)+1);
  if(f)t+='（'+res(f,(f.r.kind==='final'?'決勝':'ヒート '+(f.hi+1))+'：')+'）';
  return {t:t,lt:f?f.x.lt||[]:[],best:f?f.x.best:0};
}
// The final standings with why (both tabs). rows: {name (html), wins, losses, why, lt, best,
// lives (left), start (lives at the start of the main event; 0: not known)}
function tStandHtml(rows){
  var medal=['#e3b341','#c0c8d2','#d08a4c'];
  return '<div class="tr-step" style="margin:6px 0">順位の決め方：'+TOUR_ORDER+'。行をタップでラップ</div>'
    +'<div class="res-wrap"><table class="res-table"><tr><th class="l">順位</th><th class="l">パイロット・決め手</th><th style="white-space:nowrap">ライフ</th><th style="white-space:nowrap">勝ち</th><th style="white-space:nowrap">負け</th></tr>'
    +rows.map((p,i)=>'<tr'+(p.lt&&p.lt.length?' style="cursor:pointer" onclick="var n=this.nextElementSibling;n.style.display=n.style.display?\'\':\'none\'"':'')+'><td class="l" style="font-weight:800;white-space:nowrap;color:'+(medal[i]||'var(--tx)')+'">'+(i===0?'優勝':(i+1)+' 位')+'</td>'
      +'<td class="l">'+p.name+(p.why?'<div class="tr-step" style="white-space:normal;margin-top:2px">'+esc(p.why)+(p.lt&&p.lt.length?' ▸':'')+'</div>':'')+'</td><td style="white-space:nowrap">'+(p.start?tLife(p.lives,p.start)+'<div class="tr-step">残り '+p.lives+' / '+p.start+'</div>':p.lives)+'</td><td>'+p.wins+'</td><td>'+p.losses+'</td></tr>'
      +(p.lt&&p.lt.length?'<tr style="display:none"><td></td><td class="l" colspan="4"><div class="tr-step" style="line-height:1.7">'+p.lt.map((ms,j)=>(j+1)+' 周 '+fmt(ms)+(ms===p.best?' 🏁':'')).join('<br>')+'</div></td></tr>':'')).join('')
    +'</table></div>';
}
// Takes the heat's result (rows sorted) into the tournament.
function tRecord(ri,hi,rows){
  var r=tour.rounds[ri],h=r.heats[hi];
  rows=tAbsLast(h,rows);
  h.res=rows.map(x=>{var o={id:x.id,laps:x.laps,total:x.total,best:x.best,c3:x.c3,lt:x.lt||[]};if(x.bye)o.bye=1;if(tAbs(h,x.id))o.abs=1;if(x.pen)o.pen=x.pen;if(x.dq)o.dq=1;return o;});
  if(r.kind==='main'){
    var adv=tHeatAdv(h);
    h.res.forEach((x,i)=>{
      if(i<adv&&!x.abs)tour.wins[x.id]++;
      else{tour.losses[x.id]++;tour.lives[x.id]--;if(tour.lives[x.id]<=0){tour.lives[x.id]=0;tour.out[x.id]=ri+1;}}
    });
  }
  tour.cur=null;
  tAdvance();
}

// 欠場 (can't fly this heat): marked on a heat not flown (the one on the
// race tab too, until its race starts: tCanAbs); such a pilot is placed last
// and loses a life. When the pilots left are no more than the heat's
// winners, they win without a race (不戦勝).
function tAbs(h,id){return !!(h.abs&&h.abs.indexOf(id)>=0);}
function tAbsLast(h,rows){return rows.filter(x=>!tAbs(h,x.id)).concat(rows.filter(x=>tAbs(h,x.id)));}
function tHere(h){return h.pilots.filter(id=>!tAbs(h,id));}
// The heat can be settled without a race: who is left all go through.
function tCanSettle(r,h){
  if(!h.abs||!h.abs.length)return false;
  var n=tHere(h).length;
  return r.kind==='main'?n<=tHeatAdv(h):r.kind==='final'?n<=1:n===0;
}
async function tAbsToggle(ev,ri,hi,id){
  ev.stopPropagation();
  if(!tCanAbs(ri,hi)){
    if(tIsCur(ri,hi))toast(T_RACE_ON,5000);
    renderTour();return;
  }
  var h=tour.rounds[ri].heats[hi],old=(h.abs||[]).slice(),back=old.indexOf(id)>=0,cur=tIsCur(ri,hi);
  h.abs=back?old.filter(x=>x!==id):old.concat([id]);
  // The heat on the race tab: its pilots there follow (back on, or off).
  if(cur){
    var ns=tHeatSlots(h);
    if(!ns||!await postSlots(ns)){h.abs=old;renderTour();return;}
  }
  if(!await saveTour(cur?'✓ '+tName(id)+(back?' をレース画面に戻しました':' を欠場にしました（レース画面から外しました）'):'')){
    // not saved (said): as it was, the race tab too
    h.abs=old;
    if(cur){var os=tHeatSlots(h);if(os)await postSlots(os);}
  }
  renderTour();if(cur)renderTourBanner();
}
async function tSettle(ri,hi){
  var r=tour.rounds[ri],h=r.heats[hi];if(!isAuthed||!tCanSettle(r,h))return;
  if(tIsCur(ri,hi)&&!tRaceIdle()){toast(T_RACE_ON,5000);renderTour();return;}
  var here=tHere(h);
  if(!confirm((here.length?here.map(tName).join('、')+' を不戦勝に、':'')+h.abs.map(tName).join('、')+' を欠場にします。'))return;
  tour.undo=tSnap();delete tour.undoPen;
  tRecord(ri,hi,here.map(id=>({id:id,laps:0,total:0,best:0,c3:0,bye:1})).concat(h.abs.map(id=>({id:id,laps:0,total:0,best:0,c3:0}))));
  await saveTour('✓ 不戦勝で決めました');renderTour();renderTourBanner();
}

// The number of heats, from a quick run with made-up results.
function tEstimate(cfg,n){
  if(n<2)return {q:0,m:0};
  var save=tour;
  try{
    tour={cfg:cfg,pilots:[],pil:{},rounds:[]};
    for(var i=0;i<n;i++){tour.pilots.push(i);tour.pil[i]={name:'p'+i,freq:0,h:(cfg.hc||[])[i]||0};}
    var q=0;
    for(var r=0;r<cfg.quals;r++)q+=tQualRound(r).heats.length;
    tour.seed=tour.pilots.slice();tStartMain();
    var m=0,guard=0;
    while(tour.stage==='main'&&guard++<200){
      var rd=tour.rounds[tour.rounds.length-1];
      for(var hi=0;hi<rd.heats.length;hi++){var h=rd.heats[hi];if(h.res)continue;m++;tRecord(tour.rounds.length-1,hi,h.pilots.map(id=>({id:id,laps:0,total:0,best:0,c3:0})));}
      if(tour.stage!=='main')break;
    }
    return {q:q,m:m};
  }finally{tour=save;}
}

// ── Running a heat ───────────────────────────────────────────────────────
// The race tab's slots for heat h: its pilots, 欠場 left out (null, said:
// one isn't in the pilot list).
function tHeatSlots(h){
  var ns=[],miss=[];for(var s=0;s<N;s++)ns.push(-1);
  tHere(h).forEach((id,i)=>{var r=tRoster(id);if(r<0)miss.push(tName(id));else ns[i]=r;});
  if(miss.length){toast('⚠️ パイロット情報にいません：'+miss.join('、'),5000);return null;}
  return ns;
}
async function tourLoadHeat(ri,hi){
  if(!isAuthed)return;
  if(raceRunning||slots.some(p=>p.lapCount>0)){toast('⚠️ レース中・ラップが残っている間は変えられません（クリアしてから）',4000);return;}
  var id=tour.created;
  if(!await tHeatToRace(ri,hi))return;
  // Read again meanwhile: another organiser ended it, or took back the result
  // that had made this round.
  if(!tour||tour.created!==id||!tour.rounds[ri]||!tour.rounds[ri].heats[hi]){toast('⚠️ ほかの端末で大会が変わりました。もう一度操作してください',5000);return;}
  tour.cur={r:ri,h:hi};
  if(await saveTour()){switchTab('race');if(typeof assignMode!=='undefined'&&assignMode)toast('ℹ️ チャンネルの自動割り当ては「手動」に切り替えました',4000);return;}
  // Not saved (said). When another organiser called a heat just before, the
  // race tab is that heat's: its pilots back onto it, once the tournament has
  // been read again (saveTour asks for it).
  for(var t=tour,i=0;i<100&&tour===t;i++)await new Promise(r=>setTimeout(r,100));
  if(tour&&tour!==t&&tour.cur&&tRaceIdle())await tHeatToRace(tour.cur.r,tour.cur.h);
}
// A heat's race settings and pilots onto the race tab. false: not (said).
async function tHeatToRace(ri,hi){
  var ns=tHeatSlots(tour.rounds[ri].heats[hi]);
  if(!ns)return false;
  var race=tRaceOf(tour.rounds[ri].kind);
  var set=race.sec?{rankMode:2,timeLimitSec:race.sec,totalLaps:0}:{rankMode:0,totalLaps:race.laps};
  set.assignMode=0;   // the heat's pilots stay on their channels
  try{
    var r1=await postT('/api/settings',set,8000);
    if(!r1.ok)throw 0;
  }catch(e){toast('⚠️ レースの設定を変えられませんでした');return false;}
  if(await postSlots(ns))return true;
  toast('⚠️ パイロットをレース画面に設定できませんでした。もう一度お試しください',4000);return false;
}
// ── Penalties (コース間違いなど) ─────────────────────────────────────────
// Given in the pop-up before a heat's result is taken in: laps off (−1, −2…)
// or last in the heat. Kept in the result as pen (laps already taken off
// "laps") / dq; the lap times stay as flown.
var tPen={key:'',p:{}};   // for the heat on the race tab: {pilot: {n, dq}}
function tPenOf(ri,hi){var k=tour.created+'/'+ri+'/'+hi;if(tPen.key!==k)tPen={key:k,p:{}};return tPen.p;}
function tPenTxt(x){return x.dq?'最下位扱い':x.pen?'減点−'+x.pen+'周':'';}
function tPenApply(h,raw,pen,rule){
  return tAbsLast(h,tSort(raw.map(x=>{
    var o=Object.assign({},x),p=pen[x.id]||{},n=Math.min(p.n||0,x.laps);
    delete o.pen;delete o.dq;
    if(p.dq)o.dq=1;else if(n){o.pen=n;o.laps-=n;}
    return o;
  }),rule));
}
function tHeatRule(r){return r.kind==='qual'?tour.cfg.rule:'laps';}
// The heat on the race screen, sorted, with its penalties.
function tCaptureRows(){
  var c=tour.cur,r=tour.rounds[c.r],h=r.heats[c.h];
  return tPenApply(h,tReadHeat(h),tPenOf(c.r,c.h),tHeatRule(r));
}
// The pop-up: 'cap' (結果を取り込む), 'next' (クリア: then the next heat) or
// 'fix' (a heat taken in already: its penalties only).
var tcM=null;
function tcOpen(mode,ri,hi){
  var r=tour.rounds[ri],h=r.heats[hi],pen;
  if(mode==='fix'){
    pen={};h.res.forEach(x=>{if(x.pen||x.dq)pen[x.id]={n:x.pen||0,dq:!!x.dq};});
    tcM={mode:mode,r:ri,h:hi,pen:pen,raw:h.res.map(x=>Object.assign({},x,{laps:x.laps+(x.pen||0)}))};
  }else tcM={mode:mode,r:ri,h:hi,pen:tPenOf(ri,hi)};
  var last=r.heats.every((x,i)=>i===hi||x.res),$=id=>document.getElementById(id);
  $('tcTitle').textContent=mode==='fix'?'⚖ 減点を直す':mode==='cap'?'🏆 結果を取り込む':'🏆 大会のヒート中です';
  $('tcHeat').textContent=tHeatName(ri,hi)+(mode==='next'?'：どうしますか？':'');
  $('tcNext').textContent=mode==='fix'?'✓ この減点に直す':mode==='cap'?'✓ この結果を取り込む':last?'✓ 結果を取り込んで大会タブへ（'+(r.kind==='final'?'決勝':tRoundLabel(r)+'の最後のヒート')+'）':'✓ 結果を取り込んで次のヒートへ';
  $('tcRedo').style.display=mode==='next'?'':'none';
  $('tcNote').textContent=mode==='fix'?(ri<tour.rounds.length-1?'⚠ 次のラウンドの組み合わせは作り直されます。':'ラップはそのままで、順位とライフを計算し直します。'):'コース間違いなどは、取り込む前にここで減点できます。';
  // the race tab's pilots changed by hand meanwhile
  var off=mode==='fix'?[]:tHere(h).filter(id=>{var ri2=tRoster(id);return !slots.some(s=>s.rosterIdx===ri2&&slotInUse(s));});
  if(off.length)$('tcNote').textContent='⚠ レース画面にいないため 0 周になります：'+off.map(tName).join('、');
  $('tcNote').style.color=off.length?'var(--err)':'';
  tcRows();
  $('tourClearModal').style.display='flex';
}
function tcRows(){
  var m=tcM;if(!m||!tour||!tour.rounds[m.r])return;
  var r=tour.rounds[m.r],h=r.heats[m.h],rule=tHeatRule(r),rows=tPenApply(h,m.raw||tReadHeat(h),m.pen,rule);
  var adv=r.kind==='main'?tHeatAdv(h):0,bt=(t,x,k,on)=>'<button class="btn-secondary" style="font-size:12px;padding:5px 9px'+(on?';border-color:var(--err);color:var(--err)':'')+'" onclick="tcPen('+x.id+',\''+k+'\')">'+t+'</button>';
  document.getElementById('tcRows').innerHTML=rows.map((x,i)=>{
    var ab=tAbs(h,x.id),pt=tPenTxt(x);
    return '<div style="border-top:1px solid var(--bd);padding:7px 0"><div style="display:flex;gap:8px;align-items:baseline;font-size:13px;color:var(--tx)"><b style="white-space:nowrap">'+(ab?'—':(i+1)+' 位')+'</b><b style="flex:1;min-width:0;overflow-wrap:anywhere">'+esc(tName(x.id))+'</b>'
      +(ab?'<span class="tr-out">欠場</span>':'')+(adv?(i<adv&&!ab?'<span class="tr-adv" style="white-space:nowrap">勝ち上がり</span>':'<span class="tr-out" style="white-space:nowrap">ライフ−1</span>'):'')+'</div>'
      +(ab?'':'<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:4px"><span style="flex:1;min-width:110px">'+x.laps+' 周 '+(x.laps||x.pen?fmt(x.total):'—')+(pt?'<br><b style="color:var(--err)">'+pt+'</b>':'')+'</span>'
        // by the fastest lap or 3 laps, laps off would change nothing
        +(rule==='laps'?bt('−1周',x,'lap',!!x.pen):'')+bt('最下位',x,'dq',!!x.dq)+(pt?bt('戻す',x,'no'):'')+'</div>')+'</div>';
  }).join('');
}
function tcPen(id,k){
  var m=tcM;if(!m)return;
  var x=(m.raw||tReadHeat(tour.rounds[m.r].heats[m.h])).find(y=>y.id===id),p=m.pen[id]||{n:0};
  if(k==='no')delete m.pen[id];
  else if(k==='dq')m.pen[id]={n:0,dq:true};
  else if(x&&p.n>=x.laps){toast('ℹ️ これ以上は減らせません（0 周）');return;}
  else m.pen[id]={n:(p.dq?0:p.n)+1};
  tcRows();
}
function tourCaptureAsk(){
  if(!tour||!tour.cur||!isAuthed)return;
  if(raceRunning){toast('⚠️ ストップしてから取り込んでください');return;}
  tcOpen('cap',tour.cur.r,tour.cur.h);
}
async function tcGo(){
  var m=tcM;closeTourClear();if(!m)return;
  if(m.mode==='fix')await tPenFix(m.r,m.h,m.raw,m.pen);
  else if(tour&&tour.cur&&tour.cur.r===m.r&&tour.cur.h===m.h)await tourCapture(m.mode==='next');
}
// A flown heat's penalties can still be changed in its round, and once the
// next round is made, until that one is under way.
function tCanPenFix(ri,hi){
  var h=isAuthed&&tour&&tour.rounds[ri]&&tour.rounds[ri].heats[hi],n=tour?tour.rounds.length-1:0;
  if(!h||!h.res||h.bye||h.res.some(x=>x.bye))return false;
  return ri===n||(ri===n-1&&!tour.cur&&!tour.rounds[n].heats.some(x=>x.res&&!x.bye));
}
async function tPenFix(ri,hi,raw,pen){
  if(!tCanPenFix(ri,hi)){toast('⚠️ 次のラウンドが始まっているので、もう直せません',4000);return;}
  var r=tour.rounds[ri],h=r.heats[hi],cur=tour.cur,snap=tSnap();
  if(ri<tour.rounds.length-1){   // back to this round; the next one is made again
    tour.rounds.pop();
    if(r.kind==='qual'){tour.stage='qual';tour.seed=null;}
  }
  if(tour.stage==='done'){tour.stage='main';tour.final=null;}
  // the lives this heat gave or took, back
  if(r.kind==='main'){var adv=tHeatAdv(h);h.res.forEach((x,i)=>{
    if(i<adv&&!x.abs)tour.wins[x.id]--;
    else{tour.losses[x.id]--;tour.lives[x.id]++;if(tour.out[x.id]===ri+1)delete tour.out[x.id];}
  });}
  h.res=null;
  tRecord(ri,hi,tPenApply(h,raw,pen,tHeatRule(r)));
  if(tour.stage!=='done'&&ri===tour.rounds.length-1)tour.cur=cur;   // the heat on the race tab stays
  tour.undo=snap;tour.undoPen=1;
  await saveTour('⚖ 減点を直しました');
}
// next: the next heat straight onto the race screen. Asked before (tcOpen).
async function tourCapture(next){
  if(!tour||!tour.cur||!isAuthed)return;
  if(raceRunning){toast('⚠️ ストップしてから取り込んでください');return;}
  var c=tour.cur,rows=tCaptureRows();
  tour.undo=tSnap();delete tour.undoPen;
  tRecord(c.r,c.h,rows);
  tour.last={r:c.r,h:c.h};
  // the next heat of the same round goes straight onto the race tab; after a
  // round's last heat, the tournament tab (the new round's heats, to check and
  // call before flying)
  var nx=()=>next===true&&tour.stage!=='done'&&tour.rounds.length-1===c.r?tour.rounds[c.r].heats.findIndex(x=>!x.res):-1;
  if(!await saveTour('✓ 結果を取り込みました',nx()>=0))return;
  await clearAllLaps();
  renderTour();renderTourBanner();
  if(!tour||!tour.rounds[c.r])return;   // ended or taken back on another device meanwhile
  var ri=tour.rounds.length-1,hi=nx();
  if(hi>=0){await tourLoadHeat(ri,hi);if(!tour)return;if(tour.cur){toast('▶ 次は '+tHeatName(tour.cur.r,tour.cur.h),4000);return;}}
  if(tour.stage!=='done'&&ri!==c.r)toast('🏁 '+tRoundLabel(tour.rounds[c.r])+'が終わりました。次は '+tRoundLabel(tour.rounds[ri])+'（大会タブで組み合わせを確認）',5000);
  switchTab('tour');
}
// The race tab's クリア during a tournament heat: take the result and go on,
// or clear and fly this heat again.
function raceClearBtn(){
  if(!tour||!tour.cur||tour.stage==='done'||!isAuthed){clearAllLaps();return;}
  tcOpen('next',tour.cur.r,tour.cur.h);
}
function closeTourClear(){tcM=null;document.getElementById('tourClearModal').style.display='none';}
async function tourClearRedo(){closeTourClear();await clearAllLaps();toast('🔁 '+(tour&&tour.cur?tHeatName(tour.cur.r,tour.cur.h)+' を':'')+'やり直します',3000);}
// The state before the last capture, for ↩. The lap times are left out (they
// would double the saved size); on ↩ they come back from the heats kept.
function tSnap(){return JSON.stringify(tour,(k,v)=>k==='undo'?null:k==='lt'?undefined:v);}
function tUnsnap(){
  var old=tour,t=JSON.parse(tour.undo);t.undo=null;
  t.rounds.forEach((r,ri)=>r.heats.forEach((h,hi)=>{
    var o=old.rounds[ri]&&old.rounds[ri].heats[hi];
    if(h.res&&o&&o.res)h.res.forEach(x=>{var y=o.res.find(z=>z.id===x.id);if(y&&y.lt)x.lt=y.lt;});
  }));
  return t;
}
async function tourUndo(){
  if(!tour||!tour.undo||!isAuthed)return;
  if(!confirm(tour.undoPen?'最後の減点の変更を取り消します。よろしいですか？':'最後に取り込んだ結果を取り消します（そのヒートのラップは残りません）。減点だけを変えるときは「⚖ 減点を直す」を使ってください。よろしいですか？'))return;
  if(!tRaceIdle()){toast('⚠️ レース中・ラップが残っている間は取り消せません（クリアしてから）',4000);return;}
  var c=(tour=tUnsnap()).cur;tour.cur=null;tPen={key:'',p:{}};
  if(!await saveTour('↩ 取り消しました'))return;
  // Its pilots back on the race tab: the next heat's were left there, and
  // the heat flown again was taken in with 0 laps for everyone.
  if(c)await tourLoadHeat(c.r,c.h);
}
// Ending the tournament: the organiser picks how, in a pop-up: keep it on
// the SD card (to take up again; a finished one's results saved too), or end
// without saving (its copy on the card goes).
function tourQuit(){
  if(!tour||!isAuthed)return;
  var done=tour.stage==='done',m=document.getElementById('tQuitModal');
  if(!m){m=document.createElement('div');m.id='tQuitModal';m.className='modal-overlay';m.onclick=e=>{if(e.target===m)tQuitClose();};document.body.appendChild(m);}
  var bt=(f,t)=>'<button class="btn-secondary" style="width:100%;padding:9px 0" onclick="'+f+'">'+t+'</button>';
  m.innerHTML='<div class="modal-box"><h3>大会を終了</h3><p>どうしますか？</p>'
    +'<div style="display:flex;flex-direction:column;gap:8px">'
    +bt('tourEnd(true)',done?'結果を保存して終了':'SD に残して終了')
    +bt('tourEnd(false)','保存しないで終了')
    +bt('tQuitClose()','キャンセル')+'</div>'
    +'<p style="margin:10px 0 0">'+(done?'「結果を保存して終了」は、結果を SD カードに保存します（SD タブの「大会結果」で見られます）。':'「SD に残して終了」は、あとで大会タブから再開できます。')+'「保存しないで終了」は、SD カードの途中経過も消します。</p></div>';
  m.style.display='flex';
}
function tQuitClose(){var m=document.getElementById('tQuitModal');if(m)m.style.display='none';}
async function tourEnd(keep){
  tQuitClose();
  if(!tour||!isAuthed)return;
  var t=tour,copy=t.created?'/tourp_'+Math.floor(t.created)+'.json':'';
  if(keep&&t.stage==='done'&&!await tourSaveSd())return;
  tour=null;
  if(!await saveTour(keep?'大会を終了しました（SD カードに残しています）':'大会を終了しました（保存していません）')){tour=t;renderTour();return;}
  tourLiveRound=-1;tourLiveOpen={};
  if(!keep&&copy){try{await fetch('/api/sd/files/delete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({path:copy})});}catch(e){}}
  renderTour();renderTourBanner();
}
async function tourSaveSd(){
  if(!tour||!tour.final)return false;
  var d=new Date(),st=d.getFullYear()+pad(d.getMonth()+1,2)+pad(d.getDate(),2)+'_'+pad(d.getHours(),2)+pad(d.getMinutes(),2);
  var q=s=>'"'+String(s).replace(/"/g,'""')+'"';
  var hn=tHcList();
  var csv='﻿大会,'+q(tour.name)+'\n設定,'+q(tCfgText()+(hn.length?'（ハンデ：'+hn.join('、')+'）':'')+'・予選 '+(tour.cfg.quals?tour.cfg.quals+' 回（'+TOUR_RULES[tour.cfg.rule]+'）':'なし'))+'\n\n'
    +'順位,パイロット,勝ち,負け,ライフ,決め手,ラップ_ms,最速_ms,スタートライフ,ハンデ\n'+tour.final.map((id,i)=>{var w=tWhy(id);return [i+1,q(tName(id)),tour.wins[id]||0,tour.losses[id]||0,tour.lives[id]||0,q(w.t),w.lt.join(' '),w.best||0,tStartLives(id),tHcOf(id)].join(',');}).join('\n')+'\n';
  csv+='\nラウンド,ヒート,着順,パイロット,周回,トータル_ms,最速_ms,判定,ラップ_ms,減点\n';
  tour.rounds.forEach(r=>r.heats.forEach((h,hi)=>{(h.res||[]).forEach((x,i)=>{
    var mk=tMark(r,h,x,i);
    csv+=[tRoundName(r),hi+1,i+1,q(tName(x.id)),x.laps,x.total,x.best,mk,(x.lt||[]).join(' '),tPenTxt(x)].join(',')+'\n';
  });}));
  try{
    var r=await fetch('/api/sd/upload?path='+encodeURIComponent('/tour_'+st+'.csv')+'&token='+encodeURIComponent(authToken),{method:'POST',body:new Blob([csv],{type:'text/csv'})});
    toast(r.ok?'✓ SD に tour_'+st+'.csv を保存しました（SD タブの「大会結果」で見られます）':r.status===503?'⚠️ SD カードがありません':'⚠️ 保存エラー',4000);
    if(r.ok&&typeof sdFileList!=='undefined'&&sdFileList&&!sdFileList.some(f=>f.name==='tour_'+st+'.csv')){
      sdFileList.push({name:'tour_'+st+'.csv',size:csv.length});delete tourPast['tour_'+st+'.csv'];renderTourFiles();
    }
    return r.ok;
  }catch(e){toast('⚠️ 接続エラー');return false;}
}

// What a result meant: 勝ち上がり / ライフ-1 / 不戦勝 / 欠場 / 決勝 / 予選 (as in the CSV).
function tMark(r,h,x,i){return x.abs?'欠場':(h.bye||x.bye)?'不戦勝':r.kind==='main'?(i<tHeatAdv(h)?'勝ち上がり':'ライフ-1'):r.kind==='final'?'決勝':'予選';}
// This tournament as the SD review reads it, for the review under the final standings.
function tLivePast(){
  return {rounds:tour.rounds.map(r=>({name:tRoundName(r),heats:r.heats.map(h=>h.res?h.res.map((x,i)=>({name:tName(x.id),laps:x.laps,total:x.total,best:x.best,mark:tMark(r,h,x,i),lt:x.lt||[],pn:tPenTxt(x)})):null)}))};
}

// ── Screens ──────────────────────────────────────────────────────────────
function tRoundLabel(r){return r.kind==='qual'?'予選 '+r.no:r.kind==='final'?'決勝':'ラウンド '+r.no;}
function tRoundName(r){return r.kind==='qual'?'予選 '+r.no:r.kind==='final'?'決勝':'R'+r.no;}
function tHeatName(ri,hi){var r=tour.rounds[ri];return r.kind==='final'?'決勝':(r.kind==='qual'?'予選 '+r.no:'ラウンド '+r.no)+'・ヒート '+(hi+1);}
function renderTour(){
  var el=document.getElementById('tourBody');if(!el)return;
  if(!tour){tQuitClose();el.innerHTML=(isAuthed?'<div id="tResume"></div>'+tCreateHtml():'<div class="card"><p class="res-muted">大会は開かれていません。</p></div>')+tGuideHtml();if(isAuthed){tDraftShow();tResumeCheck();}return;}
  // viewers: this tournament's rules, open; the organiser's guide is for the organiser
  var done=tour.stage==='done';
  tIdleDrawn=tRaceIdle();
  el.innerHTML=(done?tFinalHtml()+tReviewCard():tProgressHtml())+tRulesHtml(!isAuthed)+(isAuthed?tGuideHtml():'');
  renderTourPastRound(true);
}
// ── Taking a tournament up again from the SD card ───────────────────────
// The timer copies the tournament to the card after each save, one file per
// tournament (tourp_<made>.json; tour_progress.json from an older page).
// With none on the timer (its files written again, or the tournament
// ended), the organiser picks one and carries on from it.
var T_SD_COPY=/^(tourp_\d+|tour_progress)\.json$/,tResumeList=[],T_RESUME_MAX=10;
async function tResumeCheck(){
  var sdl=[];
  try{var r=await fetch('/api/sd/files',{cache:'no-store'});if(r.ok)sdl=await r.json();}catch(e){sdl=[];}
  sdl=(Array.isArray(sdl)?sdl:[]).filter(f=>T_SD_COPY.test(f.name))
    .sort((a,b)=>(b.t||0)-(a.t||0)||(a.name<b.name?1:-1)).slice(0,T_RESUME_MAX);
  var list=[];
  for(var f of sdl){
    try{var r=await fetch('/api/sd/file?path='+encodeURIComponent('/'+f.name),{cache:'no-store'});if(!r.ok)continue;
      var d=await r.json();if(d&&d.v&&Array.isArray(d.rounds)&&d.rounds.length)list.push({file:f.name,t:d});}catch(e){}
  }
  // newest tournament first (by when it was made)
  list.sort((a,b)=>(b.t.created||0)-(a.t.created||0));
  var el=document.getElementById('tResume');if(!el||tour)return;
  tResumeList=list;
  if(!list.length){el.innerHTML='';return;}
  var h='<div class="card"><div class="res-head" style="margin:0 0 6px;flex-wrap:wrap"><b>💾 SD カードに保存された大会</b><span class="res-muted" style="white-space:normal">選んで続きから再開</span></div>';
  list.forEach(function(x,i){
    var t=x.t,ri=t.rounds.length-1,r=t.rounds[ri],n=r.heats.filter(h=>h.res).length;
    var where=t.stage==='done'?'終了（最終順位まで）':tRoundLabel(r)+'・ヒート '+n+' / '+r.heats.length+' 終了';
    h+='<div style="display:flex;align-items:center;gap:8px;padding:6px 0;border-top:'+(i?'1px solid var(--bd)':'0')+'">'
      +'<div style="flex:1;min-width:0"><div><b>'+esc(t.name||'大会')+'</b>（'+(t.pilots||[]).length+' 人）</div><div class="tr-step">'+esc(where)+'</div></div>'
      +'<button class="btn-success" style="font-size:12px;padding:4px 10px" onclick="tResume('+i+')">▶ 再開</button>'
      +'<button class="btn-secondary" style="font-size:12px;padding:4px 8px" title="SD カードから消します" onclick="tResumeDel('+i+')">🗑</button></div>';
  });
  h+='<div class="tr-step" style="margin-top:6px">レース画面に設定中だったヒートは、飛び直しになります。</div></div>';
  el.innerHTML=h;
}
async function tResume(i){
  var x=tResumeList[i];if(!x||tour||!isAuthed)return;
  if(raceRunning){toast('⚠️ レース中は再開できません');return;}
  if(!confirm('「'+(x.t.name||'大会')+'」を SD カードから再開します。よろしいですか？'))return;
  tour=JSON.parse(JSON.stringify(x.t));tour.cur=null;
  if(!await saveTour('✓ 「'+tour.name+'」を SD カードから再開しました')){tour=null;renderTour();return;}
  tResumeList=[];renderTour();renderTourBanner();
}
async function tResumeDel(i){
  var x=tResumeList[i];if(!x||!isAuthed)return;
  if(!confirm('「'+(x.t.name||'大会')+'」の途中経過を SD カードから消します。よろしいですか？'))return;
  try{var r=await fetch('/api/sd/files/delete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({path:'/'+x.file})});
    var d=r.ok?await r.json():{};toast(d.ok?'🗑 消しました':'⚠️ 消せませんでした');}catch(e){toast('⚠️ 接続エラー');}
  tResumeCheck();
}
function tReviewCard(){return '<div class="card"><div class="res-head" style="margin:0 0 6px;flex-wrap:wrap"><b>ヒートの振り返り</b><span class="res-muted" style="white-space:normal">ラウンドを選び、行をタップでラップ</span></div><div id="tpLive"></div></div>';}
// Changing the tournament's name and its date (a tournament made the day
// before, or on a phone with the wrong date): the organiser's.
var tNameEditing=false;
function tNameBtn(){return isAuthed?'<button class="btn-secondary" style="font-size:12px;padding:2px 8px;margin-left:6px" title="大会名と日付を変えます" onclick="tNameEditing=!tNameEditing;renderTour()">✏</button>':'';}
function tNameForm(){
  if(!tNameEditing||!isAuthed)return '';
  var n=tNameParts(tour.name);
  return '<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:6px 0 10px"><input type="text" id="tnName" maxlength="30" value="'+esc(n.base)+'" placeholder="大会" style="flex:1;min-width:120px;'+T_INP+'">'
    +'<input type="date" id="tnDate" value="'+esc(tIsoDay(n.day||tour.day))+'" style="width:140px;'+T_INP+'">'
    +'<button class="btn-success" style="font-size:12px;padding:5px 10px" onclick="tNameSave()">保存</button><button class="btn-secondary" style="font-size:12px;padding:5px 10px" onclick="tNameEditing=false;renderTour()">やめる</button></div>';
}
async function tNameSave(){
  if(!tour||!isAuthed)return;
  var base=(document.getElementById('tnName').value||'').trim()||'大会',day=tSlashDay(document.getElementById('tnDate').value);
  var was={name:tour.name,day:tour.day};
  tour.name=base+' '+day;tour.day=day;
  if(!await saveTour('✓ 大会名を「'+tour.name+'」にしました')){tour.name=was.name;tour.day=was.day;return;}
  tNameEditing=false;renderTour();renderTourBanner();
}
function tSteps(){
  var h='<div class="tr-steps">';
  tour.rounds.forEach((r,i)=>{var now=i===tour.rounds.length-1&&tour.stage!=='done';h+='<span class="'+(now?'now':'done')+'">'+tRoundName(r)+'</span>';});
  if(tour.stage!=='done'&&tour.rounds[tour.rounds.length-1].kind!=='final')h+='<span>…</span><span>決勝</span>';
  return h+'</div>';
}
function tCfgText(){var c=tour.cfg;var hn=tHcList().length;return 'ライフ '+c.lives+(hn?'・ハンデ '+hn+' 人':'')+(c.pair==='man'?'・登録の順':c.pair==='rand'?'・ランダム':'')+'・'+c.size+' 人・上位 '+c.adv+' 人・'+tRaceTxt();}
function tHeatHtml(ri,hi,isNext){
  var r=tour.rounds[ri],h=r.heats[hi],done=!!h.res,cur=tour.cur&&tour.cur.r===ri&&tour.cur.h===hi;
  var tag=done?'<span class="tr-tag done">終了</span>':cur?'<span class="tr-tag next">レース画面に設定中</span>':isNext?'<span class="tr-tag next">次</span>':'<span class="tr-tag">待ち</span>';
  var btn=!done&&isAuthed?'<button class="'+(isNext?'btn-success':'btn-secondary')+'" style="font-size:12px;padding:5px 10px" onclick="tourLoadHeat('+ri+','+hi+')">'+(cur?'レース画面へ':'▶ このヒートを開始')+'</button>':'';
  // calling pilots is the organiser's (logged in)
  if(done&&tCanPenFix(ri,hi))btn='<button class="btn-secondary" style="font-size:12px;padding:5px 8px" onclick="tcOpen(\'fix\','+ri+','+hi+')">⚖ 減点を直す</button>'+btn;
  if(!done&&isAuthed)btn='<button class="btn-secondary" style="font-size:12px;padding:5px 8px" title="このヒートのパイロットを読み上げて呼びます" onclick="tourCall('+ri+','+hi+')">📢 呼び出し</button>'+btn;
  var adv=r.kind==='main'?tHeatAdv(h):0,ab=!done&&tCanAbs(ri,hi);
  var list=h.bye?h.pilots.map((id,i)=>{var sel=tCanEdit(ri,hi)&&tSwapSel&&tSwapSel.r===ri&&tSwapSel.h===hi&&tSwapSel.i===i,ed=tCanEdit(ri,hi);return '<div class="tr-p'+(ed?' ed':'')+(sel?' sel':'')+'"'+(ed?' onclick="tSwapTap('+ri+','+hi+','+i+')"':'')+'><span class="tr-ch vc">'+tChan(tFreq(id))+'</span><span>'+tDot(id)+esc(tName(id))+tHc(id)+'</span><span class="tr-step">不戦勝（レースなし・ライフそのまま）</span><span><span class="tr-adv">✓</span></span></div>';}).join('')
    :done?h.res.map((x,i)=>{var lt=x.abs||x.bye?[]:x.lt||[],k=ri+'/'+hi+'/'+i,open=lt.length&&tHeatOpen[k];
      // a row with laps opens them on a tap (everyone can look)
      return '<div class="tr-p"'+(x.abs?' style="opacity:.55"':lt.length?' style="cursor:pointer" onclick="tHeatLaps(\''+k+'\')"':'')+'><span class="tr-ch">'+(x.abs?'欠場':x.bye?'—':(i+1)+' 位')+'</span><span>'+tDot(x.id)+esc(tName(x.id))+(lt.length?' <span class="res-muted">'+(open?'▾':'▸')+'</span>':'')+'</span><span class="tr-step">'+(x.abs?'欠場':x.bye?'不戦勝（レースなし）':x.laps+' 周 '+(tPenTxt(x)?'<b class="tr-out">'+tPenTxt(x)+'</b> ':'')+(x.laps?fmt(x.total):'')+(x.best?'・最速 '+fmt(x.best):''))+'</span><span>'+(r.kind==='main'?(i<adv&&!x.abs?'<span class="tr-adv">✓</span>':'<span class="tr-out">−1</span>'):'')+'</span></div>'
        +(open?'<div class="tr-step" style="padding:2px 0 6px 72px;line-height:1.7">'+lt.map((ms,j)=>(j+1)+' 周 '+fmt(ms)+(ms===x.best?' 🏁':'')).join('<br>')+'</div>':'');}).join('')
    :h.pilots.map((id,i)=>{var p=tPil(id),f=tFreq(id),ed=tCanEdit(ri,hi),sel=ed&&tSwapSel&&tSwapSel.r===ri&&tSwapSel.h===hi&&tSwapSel.i===i;return '<div class="tr-p'+(ed?' ed':'')+(sel?' sel':'')+(tAbs(h,id)?' absent':'')+'"'+(ed?' onclick="tSwapTap('+ri+','+hi+','+i+')"':'')+'><span class="tr-ch vc" title="'+(f?f+' MHz':'')+'">'+tChan(f)+'</span><span>'+tDot(id)+esc(p.name)+tHc(id)+'</span><span>'+tLife(r.kind==='qual'?tStartLives(id):tour.lives[id],tour.cfg.lives)+'</span><span>'+(ab?'<button class="tr-abs'+(tAbs(h,id)?' on':'')+'" onclick="tAbsToggle(event,'+ri+','+hi+','+id+')">欠場</button>':tAbs(h,id)?'<span class="tr-out">欠場</span>':'')+'</span></div>';}).join('');
  var dup=done?[]:tClash(h),fix=dup.length&&isAuthed&&!cur;
  return '<div class="tr-heat'+(isNext&&!done?' next':'')+'"><div class="h"><b>'+(r.kind==='final'?'決勝':'ヒート '+(hi+1))+'</b>'+tag+(dup.length?'<span class="tr-tag warn"'+(fix?' style="cursor:pointer" onclick="tFixOpen('+ri+','+hi+')"':'')+'>⚠ 同じ周波数'+(fix?' ▶ 変える':'')+'</span>':'')+'<span style="flex:1"></span>'+btn+'</div>'+list+(fix&&tFixAt&&tFixAt.r===ri&&tFixAt.h===hi?tFixHtml(h,dup):'')
    +(!done&&isAuthed&&(!cur||ab)&&tCanSettle(r,h)?'<div style="display:flex;justify-content:flex-end;margin-top:6px"><button class="btn-success" style="font-size:12px;padding:5px 10px" onclick="tSettle('+ri+','+hi+')">✓ 不戦勝で決める（レースなし）</button></div>':'')+'</div>';
}
var tHeatOpen={};
function tHeatLaps(k){tHeatOpen[k]=!tHeatOpen[k];renderTour();}
// Pilots in heat h sharing a frequency with another one there.
function tClash(h){var fs=h.pilots.map(tFreq);return h.pilots.filter((id,i)=>fs[i]&&fs.indexOf(fs[i])!==fs.lastIndexOf(fs[i]));}
// Changing one of them to a free channel (the pilot's roster entry; the quad's
// VTX is changed by the pilot).
var tFixAt=null;
function tFixOpen(ri,hi){tFixAt=tFixAt&&tFixAt.r===ri&&tFixAt.h===hi?null:{r:ri,h:hi};renderTour();}
function tFixHtml(h,dup){
  var used=h.pilots.map(tFreq),opts='';
  for(var b in BANDS){var g='';BANDS[b].f.forEach((f,i)=>{if(f>=F_MIN&&f<=F_MAX&&used.indexOf(f)<0)g+='<option value="'+f+'">'+b+(i+1)+' '+f+'</option>';});if(g)opts+='<optgroup label="'+BANDS[b].name+'">'+g+'</optgroup>';}
  var sel='background:var(--sf2);border:1px solid var(--bd);color:var(--tx);border-radius:6px;padding:5px 6px;font-size:13px';
  return '<div class="tr-fix"><div class="tr-step">重なっている人のチャネルを変えます（パイロット情報を書き換えます。機体の VTX はパイロットが合わせてください）</div>'
    +'<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:6px"><select id="tfxP" style="'+sel+'">'+dup.map(id=>'<option value="'+id+'">'+esc(tName(id))+'（'+freqLabel(tFreq(id))+'）</option>').join('')+'</select>'
    +'<span>▶</span><select id="tfxF" style="'+sel+'">'+opts+'</select>'
    +'<button class="btn-success" style="font-size:12px;padding:5px 10px" onclick="tFixApply()">変更</button><button class="btn-secondary" style="font-size:12px;padding:5px 10px" onclick="tFixOpen('+tFixAt.r+','+tFixAt.h+')">やめる</button></div></div>';
}
async function tFixApply(){
  if(!isAuthed||!tFixAt)return;
  if(raceRunning){toast('⚠️ レース中は変えられません');return;}
  var id=+document.getElementById('tfxP').value,f=+document.getElementById('tfxF').value,ri=tRoster(id),rec=ri>=0?rosterById[ri]:null;
  if(!rec){toast('⚠️ パイロット情報にいません：'+tName(id),5000);return;}
  if(!f)return;
  try{
    var r=await fetch('/api/pilots',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:ri,name:rec.name,yomi:rec.yomi||'',freq:f})});
    if(r.status===507){toast(NVS_FULL,6000);return;}
    if(!r.ok){toast('⚠️ 更新エラー');return;}
  }catch(e){toast('⚠️ 接続エラー');return;}
  tPil(id).freq=f;tFixAt=null;
  await saveTour();
  await loadRoster();buildRaceCards();buildCalibCards();renderTour();
  toast('✓ '+rec.name+' を '+freqLabel(f)+' にしました。機体の VTX も合わせてください',6000);
}
// Changing the pairing by hand (random or registration order alike): a heat
// not flown and not on the race screen can change.
var tSwapSel=null;
function tCanEdit(ri,hi){
  if(!tour||!isAuthed||ri!==tour.rounds.length-1||tour.stage==='done')return false;
  var h=tour.rounds[ri].heats[hi];return (!h.res||h.bye)&&!(tour.cur&&tour.cur.r===ri&&tour.cur.h===hi);
}
function tIsCur(ri,hi){return !!(tour&&tour.cur&&tour.cur.r===ri&&tour.cur.h===hi);}
// The race tab is free for the heat on it: nothing started since the last
// Clear, and no start under way.
function tRaceIdle(){return !raceRunning&&!raceStarted&&!waitH&&!countdownH&&performance.now()>=readyUntil&&!slots.some(p=>p.lapCount>0);}
var T_RACE_ON='⚠️ レースが始まっているので変えられません（やり直すときは、レース画面の「クリア」で「このヒートをやり直す」を選んだあと）';
// 欠場 can change where the pairing can (tCanEdit), and on the heat on the
// race tab until its race starts, or once cleared to fly it again (marked by
// mistake, or the pilot made it after all).
function tCanAbs(ri,hi){
  if(tCanEdit(ri,hi))return true;
  if(!tIsCur(ri,hi)||!isAuthed||ri!==tour.rounds.length-1||tour.stage==='done')return false;
  return !tour.rounds[ri].heats[hi].res&&tRaceIdle();
}
// The race's state the heats were drawn with (tCanAbs): drawn again when it
// changes (setBtns: a race started, cleared).
var tIdleDrawn=null;
function tourRaceChanged(){if(tRaceIdle())tPen={key:'',p:{}};   // cleared, or flown again: no penalties left over
  if(isAuthed&&tour&&tour.cur&&tRaceIdle()!==tIdleDrawn)renderTour();}
async function tSwapTap(ri,hi,i){
  if(!tCanEdit(ri,hi))return;
  var s=tSwapSel;
  if(!s||s.r!==ri||!tCanEdit(s.r,s.h)){tSwapSel={r:ri,h:hi,i:i};renderTour();return;}
  tSwapSel=null;
  if(s.h!==hi||s.i!==i){
    var hs=tour.rounds[ri].heats,a=hs[s.h].pilots,b=hs[hi].pilots,t=a[s.i];a[s.i]=b[i];b[i]=t;
    [hs[s.h],hs[hi]].forEach(x=>{if(x.bye)x.res=tBye(x.pilots).res;if(x.abs)x.abs=x.abs.filter(id=>x.pilots.indexOf(id)>=0);});
    await saveTour();
  }
  renderTour();
}
// The last heat taken in, when it isn't in the list shown (its round is
// over): its penalties can still be changed from here.
function tPenLastBtn(){
  var l=tour.last;
  if(!l||!tCanPenFix(l.r,l.h)||(tour.stage!=='done'&&l.r===tour.rounds.length-1))return '';
  return '<button class="btn-secondary" onclick="tcOpen(\'fix\','+l.r+','+l.h+')">⚖ '+tHeatName(l.r,l.h)+' の減点を直す</button>';
}
function tProgressHtml(){
  var ri=tour.rounds.length-1,r=tour.rounds[ri],next=r.heats.findIndex(h=>!h.res);
  var h='<div class="card"><div class="tr-head"><b>🏆 '+esc(tour.name)+'</b>'+tNameBtn()+'<span class="tr-step">'+tCfgText()+'</span></div>'+tNameForm()+tSteps();
  var alive=r.kind==='qual'?tour.pilots.length:tour.seed.filter(id=>tour.lives[id]>0).length;
  h+='<div class="tr-step" style="margin-bottom:8px">'+(r.kind==='qual'?'予選 '+r.no+' / '+tour.cfg.quals+'：全員が飛び、'+TOUR_RULES[tour.cfg.rule]+'で順位を決めます。'
    :r.kind==='final'?'決勝：残り '+alive+' 人。':'ラウンド '+r.no+'：残り '+alive+' 人。ライフが同じ人どうしで組んでいます。')+'</div>';
  if(r.heats.some((x,hi)=>tCanAbs(ri,hi)))h+='<div class="tr-step" style="margin-bottom:8px">✋ 組み合わせを変えるときは、入れ替えたい 2 人を順にタップ（別のヒートどうしでも OK。飛んだヒートとレース画面に設定中のヒートは入れ替えられません）。飛べない人は「欠場」（ライフ −1。もう一度押すと戻せます）。レース画面に設定中のヒートも、スタート前（やり直すときは「クリア」のあと）なら「欠場」を付け外しできます。残りが勝ち上がり人数以下なら「不戦勝で決める」でレースなしで進めます</div>';
  if(isAuthed)h+='<div style="display:flex;justify-content:flex-end;margin-bottom:8px"><button id="tRoundSayBtn" class="btn-secondary" title="このラウンドの全ヒートの組み合わせを読み上げます" onclick="tourSayRound('+ri+')">'+tRoundSayText()+'</button></div>';
  r.heats.forEach((x,hi)=>{h+=tHeatHtml(ri,hi,hi===next);});
  h+='<div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap"><button class="btn-secondary" onclick="tourImgOpen()">🖼 画像（組み合わせ・結果）</button>'+(isAuthed?tPenLastBtn()+(tour.undo?'<button class="btn-secondary" onclick="tourUndo()">↩ '+(tour.undoPen?'減点の変更':'最後の取り込み')+'を取り消す</button>':'')+'<button class="btn-secondary" onclick="tourQuit()">大会を終了</button>':'')+'</div>';
  if(isAuthed)h+='<div class="tr-step" style="margin-top:6px;text-align:right">💾 大会は保存するたびに SD カードにも写します（大会ごとに別のファイル）。タイマーから消えても、大会タブから選んで再開できます</div>';
  h+='</div>';
  if(tour.stage==='main'){
    h+='<div class="card"><div class="res-head" style="flex-wrap:wrap"><b>❤ 残りライフ</b><span class="res-muted" style="white-space:normal">負けるたびに 1 減り、0 で敗退</span></div>'
      +'<div class="res-wrap"><table class="res-table res-nowrap"><tr><th class="l">シード</th><th class="l">パイロット</th><th>ライフ</th><th>勝ち</th><th>負け</th></tr>'
      +tour.seed.map((id,i)=>'<tr'+(tour.lives[id]?'':' style="opacity:.45"')+'><td class="l">'+(i+1)+'</td><td class="l">'+tDot(id)+esc(tName(id))+tHc(id)+'</td><td>'+(tour.lives[id]?tLife(tour.lives[id],tour.cfg.lives):'<span class="tr-out">敗退</span>')+'</td><td>'+tour.wins[id]+'</td><td>'+tour.losses[id]+'</td></tr>').join('')
      +'</table></div></div>';
  }
  // The heats flown so far, by round (the same view as under the final
  // standings): drawn on its own (renderTourPastRound), so opening a round
  // or a pilot's laps stays open when the page is drawn again.
  h+=tReviewCard();
  return h;
}
function tFinalHtml(){
  var h='<div class="card"><div class="tr-head"><b>🏆 '+esc(tour.name)+'　最終順位</b>'+tNameBtn()+'<span class="tr-step">'+tour.rounds.reduce((a,r)=>a+r.heats.length,0)+' ヒート</span></div>'+tNameForm()+tSteps()
    +tStandHtml(tour.final.map(id=>{var w=tWhy(id);return {name:tDot(id)+esc(tName(id))+tHc(id),wins:tour.wins[id]||0,losses:tour.losses[id]||0,why:w.t,lt:w.lt,best:w.best,lives:tour.lives[id]||0,start:tStartLives(id)};}));
  h+='<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;flex-wrap:wrap"><button class="btn-secondary" onclick="tourImgOpen()">🖼 画像</button>'+(isAuthed?tPenLastBtn()+(tour.undo?'<button class="btn-secondary" onclick="tourUndo()">↩ 取り消す</button>':'')+'<button class="btn-secondary" onclick="tourQuit()">終了</button>':'')+'</div>';
  return h+'</div>';
}

// The create form.
function tSel(id,opts,val){return '<select id="'+id+'" onchange="tDraftRead()" style="flex:1;background:var(--sf2);border:1px solid var(--bd);color:var(--tx);border-radius:6px;padding:6px 8px;font-size:13px">'+opts.map(o=>'<option value="'+o[0]+'"'+(String(o[0])===String(val)?' selected':'')+'>'+o[1]+'</option>').join('')+'</select>';}
function tRow(l,c){return '<div class="config-row" style="gap:8px"><label style="width:110px">'+l+'</label>'+c+'</div>';}
// The name typed (default "大会") and the date, added on its own: "大会 2026/12/02"
// (today, this browser's clock).
function tToday(){var d=new Date();return d.getFullYear()+'/'+pad(d.getMonth()+1,2)+'/'+pad(d.getDate(),2);}
// The date as the date picker has it (2026-12-02) and as in the name (2026/12/02).
function tIsoDay(day){return String(day||tToday()).replace(/\//g,'-');}
function tSlashDay(iso){var m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(iso||'');return m?m[1]+'/'+m[2]+'/'+m[3]:tToday();}
// A tournament's name split into the name typed and its date.
function tNameParts(name){var m=/^(.*?)\s*(\d{4}\/\d{2}\/\d{2})$/.exec(name||'');return m?{base:m[1],day:m[2]}:{base:name||'',day:''};}
var T_INP='background:var(--sf2);border:1px solid var(--bd);color:var(--tx);border-radius:6px;padding:6px 8px;font-size:13px';
function tCreateHtml(){
  if(!tourDraft)tourDraft={name:'大会',pick:rosterData.map(r=>r.id),lives:2,hcap:0,hpick:[],hc:{},pair:'rand',size:4,adv:2,quals:0,rule:'laps',race:'l3'};
  var d=tourDraft;
  return '<div class="global-config-card"><h3 class="global-title">🏆 大会を作る</h3>'
    +tRow('大会名','<input type="text" id="tdName" maxlength="30" value="'+esc(d.name)+'" placeholder="大会" oninput="tDraftRead()" style="flex:1;min-width:0;'+T_INP+'"><input type="date" id="tdDate" value="'+esc(d.date||tIsoDay())+'" onchange="tDraftRead()" title="大会名の日付（変えられます）" style="width:140px;'+T_INP+'">')
    +'<div class="config-row" style="gap:8px;align-items:flex-start"><label style="width:110px;margin-top:6px">参加パイロット</label><div style="flex:1"><div class="tr-chips" id="tdPilots"></div>'
    +'<div class="tr-step" style="margin-top:6px"><span id="tdCount"></span>　<a href="#" onclick="tDraftAll(true);return false" style="color:var(--accent)">全員</a>・<a href="#" onclick="tDraftAll(false);return false" style="color:var(--accent)">解除</a></div></div></div>'
    +tRow('ライフ',tSel('tdLives',[1,2,3,4,5].map(n=>[n,n+'（'+n+' 回負けで敗退）']),d.lives))
    // ハンデ制: none, the same −k for all chosen (hpick), or each pilot's own (hc)
    +(d.lives>=2?tRow('ハンデ制',tSel('tdHcap',[[0,'なし']].concat(Array.from({length:d.lives-1},(_,i)=>[i+1,'−'+(i+1)+'（ライフ '+(d.lives-i-1)+' から・選んだ人）']),[['p','人ごとに選ぶ']]),d.hcap))
      +(d.hcap?'<div class="config-row" style="gap:8px;align-items:flex-start"><label style="width:110px;margin-top:6px">ハンデの人</label><div style="flex:1"><div class="tr-chips" id="tdHPilots"></div><div class="tr-step" style="margin-top:6px">'
        +(d.hcap==='p'?'人ごとに −1 から −'+(d.lives-1)+' まで選べます（−2 ならライフ '+Math.max(1,d.lives-2)+' から）。':'選んだ人は −'+d.hcap+'（ライフ '+(d.lives-d.hcap)+'）から始まります。')+'</div></div></div>':''):'')
    +tRow('1 ヒートの人数',tSel('tdSize',[2,3,4,5,6,7,8].map(n=>[n,n+' 人']),d.size))
    +tRow('勝ち上がり','<span id="tdAdvBox" style="flex:1;display:flex"></span>')
    +tRow('組み合わせ',tSel('tdPair',[['rand','ランダム'],['man','登録の順']],d.pair))
    +tRow('予選',tSel('tdQuals',[[0,'なし'],[1,'1 回'],[2,'2 回'],[3,'3 回']],d.quals))
    +tRow('予選の順位',tSel('tdRule',Object.keys(TOUR_RULES).map(k=>[k,TOUR_RULES[k]]),d.rule))
    +(d.quals?tRow('予選の 1 ヒート',tSel('tdQRace',[['','本戦と同じ']].concat(TOUR_RACES.map(x=>[x.k,x.t])),d.qrace||'')):'')
    +tRow(d.quals?'本戦の 1 ヒート':'1 ヒート',tSel('tdRace',TOUR_RACES.map(x=>[x.k,x.t]),d.race))
    +'<div class="tr-est" id="tdEst"></div>'
    +'<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px"><button class="btn-success" onclick="tourCreate()">大会を始める</button></div></div>';
}
function tDraftShow(){
  var d=tourDraft,box=document.getElementById('tdPilots');if(!box)return;
  d.pick=d.pick.filter(id=>rosterById[id]);
  box.innerHTML=rosterData.map((r,i)=>'<label class="tr-chip'+(d.pick.indexOf(r.id)>=0?' on':'')+'"><input type="checkbox" data-id="'+r.id+'"'+(d.pick.indexOf(r.id)>=0?' checked':'')+' onchange="tDraftRead()"><span class="res-dot" style="background:'+PCOLORS[i%PCOLORS.length]+'"></span>'+esc(r.name)+'</label>').join('');
  var hb=document.getElementById('tdHPilots');
  d.hpick=d.hpick.filter(id=>d.pick.indexOf(id)>=0);
  if(hb&&d.hcap!=='p')hb.innerHTML=rosterData.filter(r=>d.pick.indexOf(r.id)>=0).map(r=>'<label class="tr-chip'+(d.hpick.indexOf(r.id)>=0?' on':'')+'"><input type="checkbox" data-hid="'+r.id+'"'+(d.hpick.indexOf(r.id)>=0?' checked':'')+' onchange="tDraftRead()">'+esc(r.name)+'</label>').join('')||'<span class="res-muted">参加パイロットを選んでください</span>';
  else if(hb)hb.innerHTML=rosterData.filter(r=>d.pick.indexOf(r.id)>=0).map(r=>{var k=d.hc[r.id]||0;
    return '<label class="tr-chip'+(k?' on':'')+'">'+esc(r.name)+'<select data-hid="'+r.id+'" onchange="tDraftRead()" style="margin-left:4px;background:var(--sf2);border:1px solid var(--bd);color:var(--tx);border-radius:4px;font-size:12px;padding:1px 2px">'
      +Array.from({length:d.lives},(_,i)=>'<option value="'+i+'"'+(i===k?' selected':'')+'>'+(i?'−'+i:'なし')+'</option>').join('')+'</select></label>';}).join('')||'<span class="res-muted">参加パイロットを選んでください</span>';
  // top 1 up to all but one of a heat
  var maxAdv=Math.max(1,d.size-1);if(d.adv>maxAdv)d.adv=maxAdv;
  document.getElementById('tdAdvBox').innerHTML=tSel('tdAdv',Array.from({length:maxAdv},(_,i)=>[i+1,'上位 '+(i+1)+' 人']),d.adv);
  document.getElementById('tdCount').textContent=d.pick.length+' 人を選択中';
  var n=d.pick.length,e=document.getElementById('tdEst');
  if(n<2){e.textContent='2 人以上選んでください。';return;}
  var est=tEstimate({lives:d.lives,hc:tDraftHc(),size:d.size,adv:d.adv,quals:d.quals,rule:d.rule,race:d.race},n);
  var perOf=k=>{var x=TOUR_RACES.find(y=>y.k===k);return x.sec?x.sec/60+2:Math.max(3,Math.round(2+x.laps*0.4));};
  var per=perOf(d.race),qp=perOf(d.qrace||d.race),tot=est.q+est.m;
  e.innerHTML='見込み：'+(est.q?'予選 '+est.q+' ヒート ＋ ':'')+'本戦 約 '+est.m+' ヒート ＝ <b style="color:var(--tx)">約 '+tot+' ヒート</b>（1 ヒート '+(est.q&&qp!==per?'予選 '+qp+' 分・本戦 '+per:per)+' 分なら 約 '+Math.round(est.q*qp+est.m*per)+' 分）<br>同じ周波数のパイロットは、なるべく別のヒートにします。';
}
function tDraftRead(){
  var d=tourDraft,v=id=>document.getElementById(id);
  d.name=v('tdName').value;
  if(v('tdDate'))d.date=v('tdDate').value;
  d.pick=[...document.querySelectorAll('#tdPilots input[data-id]')].filter(x=>x.checked).map(x=>+x.dataset.id);
  var lv=d.lives,hc=d.hcap;d.lives=+v('tdLives').value;
  // the pilots as shown (ticks, or each one's −k), then the mode chosen now
  if(v('tdHPilots')&&hc!=='p')d.hpick=[...document.querySelectorAll('#tdHPilots input[data-hid]')].filter(x=>x.checked).map(x=>+x.dataset.hid);
  document.querySelectorAll('#tdHPilots select[data-hid]').forEach(x=>{var k=+x.value;if(k)d.hc[x.dataset.hid]=k;else delete d.hc[x.dataset.hid];});
  if(v('tdHcap')){var hv=v('tdHcap').value;d.hcap=hv==='p'?'p':+hv;}
  // each pilot's handicap: −1 up to one life short of all (lives 2: −1 … lives 5: −4)
  if(d.lives<2)d.hcap=0;
  if(d.hcap!=='p'&&d.hcap>d.lives-1)d.hcap=d.lives-1;
  for(var k in d.hc)if(d.hc[k]>d.lives-1)d.hc[k]=d.lives-1;
  d.size=+v('tdSize').value;d.adv=+(v('tdAdv')?v('tdAdv').value:d.adv);var q0=d.quals;d.quals=+v('tdQuals').value;if(v('tdQRace'))d.qrace=v('tdQRace').value;d.pair=v('tdPair').value;d.rule=v('tdRule').value;d.race=v('tdRace').value;
  // the handicap rows come and go with the lives / ハンデ制, the
  // qualifying's heat with the qualifying
  if(lv!==d.lives||hc!==d.hcap||!q0!==!d.quals){renderTour();return;}
  tDraftShow();
}
// The handicaps of the pilots picked, in their tournament order (none when off).
function tDraftHc(){var d=tourDraft;return rosterData.filter(r=>d.pick.indexOf(r.id)>=0).map(r=>d.lives<2||!d.hcap?0:d.hcap==='p'?Math.min(d.lives-1,d.hc[r.id]||0):d.hpick.indexOf(r.id)>=0?Math.min(d.lives-1,d.hcap):0);}
function tDraftAll(on){tourDraft.pick=on?rosterData.map(r=>r.id):[];tDraftShow();}
async function tourCreate(){
  var d=tourDraft;
  if(d.pick.length<2){toast('⚠️ 2 人以上選んでください');return;}
  tHeatOpen={};   // laps opened in the last tournament's heats
  // pilots are found by name in each heat: the same name twice can't be told apart
  var nm=d.pick.map(id=>rosterById[id]&&rosterById[id].name),dup=nm.filter((x,i)=>nm.indexOf(x)!==i);
  if(dup.length){toast('⚠️ 同じ名前のパイロットがいます：'+dup[0]+'（名前を変えてください）',5000);return;}
  var day=tSlashDay(d.date);
  var t={v:1,name:((d.name||'').trim()||'大会')+' '+day,day:day,created:Date.now(),cfg:{lives:d.lives,pair:d.pair,size:d.size,adv:d.adv,quals:d.quals,rule:d.rule,race:d.race},
    pilots:[],pil:{},rounds:[],stage:'qual',cur:null};
  if(d.quals&&d.qrace&&d.qrace!==d.race)t.cfg.qrace=d.qrace;
  // pilots keep their roster order; ids are their place in the tournament
  var hc=tDraftHc();
  rosterData.filter(r=>d.pick.indexOf(r.id)>=0).forEach((r,i)=>{t.pilots.push(i);t.pil[i]={name:r.name,freq:r.freq||0,ri:r.id};if(hc[i])t.pil[i].h=hc[i];});
  tour=t;tourLiveRound=-1;tourLiveOpen={};
  if(t.cfg.quals>0)t.rounds.push(tQualRound(0));
  else{t.seed=d.pair==='rand'?tShuffle(t.pilots):t.pilots.slice();tStartMain();}
  if(await saveTour('🏆 大会を始めました')){tourDraft=null;renderTour();renderTourBanner();}
}

// ── The race tab's banner while a heat is set ────────────────────────────
function renderTourBanner(){
  var el=document.getElementById('tourBanner');if(!el)return;
  if(!tour||!tour.cur||tour.stage==='done'){el.style.display='none';return;}
  var c=tour.cur,r=tour.rounds[c.r],h=r.heats[c.h];
  var adv=r.kind==='main'?tHeatAdv(h):0,race=tRaceOf(r.kind);
  el.style.display='block';
  // the buttons always in the same places (4 cells, a 2x2 grid on a phone),
  // whatever the heat's name; one that can't be used now is greyed out
  var nx=tNextHeat(),b=(t,on,cls,fn)=>'<button class="'+cls+'"'+(on?' onclick="'+fn+'"':' disabled')+'>'+t+'</button>';
  el.innerHTML='<div class="tr-bt"><span>🏆</span><b>'+tHeatName(c.r,c.h)+'</b><span class="tr-step">'+(r.kind==='main'?'上位 '+adv+' 人が勝ち上がり・':r.kind==='qual'?TOUR_RULES[tour.cfg.rule]+'で順位・':'')+race.t+'</span></div>'
    +'<div class="tr-bb">'+b('📢 呼び出し',isAuthed,'btn-secondary','tourCall('+c.r+','+c.h+')')
    +b('📢 次の準備',isAuthed&&nx>=0,'btn-secondary','tourCallNext()')
    +b('結果を取り込む',isAuthed,'btn-success','tourCaptureAsk()')
    +b('大会に戻る',true,'btn-secondary',"switchTab('tour')")+'</div>';
}

// ── Calling pilots (read out on this device, by a button) ──────────────
var T_KANA={R:'アール',F:'エフ',A:'エー',B:'ビー',E:'イー',L:'エル'};
function tChanSay(f){if(!f)return '';for(var b in BANDS){var i=BANDS[b].f.indexOf(f);if(i>=0)return T_KANA[b]+(i+1);}return f+'メガヘルツ';}
function tSayName(id){var ri=tRoster(id),r=ri>=0?rosterById[ri]:null;return r?getSpokenName(r):tName(id);}
function tHeatSay(ri,hi){return tHeatName(ri,hi).replace(/・/g,'、').replace(/ /g,'');}
// The lines said: one utterance each, so there is a pause between pilots.
function tCallLines(ri,hi){
  var r=tour.rounds[ri],h=r.heats[hi],L=[tHeatSay(ri,hi)+'の呼び出しです。'];
  tHere(h).forEach(id=>L.push(tChanSay(tFreq(id))+'、'+tSayName(id)+'さん。'));
  if(r.kind==='main')L.push('上位'+tHeatAdv(h)+'人が勝ち上がりです。');
  L.push('準備をお願いします。');
  return L;
}
// The round's heats read out, all of them: the organiser's announcement.
// Pressed again while it is being said: stop.
function tRoundLines(ri){
  var r=tour.rounds[ri],L=[tRoundLabel(r).replace(/ /g,'')+'の組み合わせを発表します。'];
  r.heats.forEach((h,hi)=>{
    var here=tHere(h);if(!here.length)return;
    if(h.bye){L.push('ヒート'+(hi+1)+'、'+here.map(id=>tSayName(id)+'さん').join('、')+'は、不戦勝です。');return;}
    if(r.kind!=='final')L.push('ヒート'+(hi+1)+'。');
    here.forEach(id=>L.push(tChanSay(tFreq(id))+'、'+tSayName(id)+'さん。'));
  });
  L.push('以上です。');
  return L;
}
function tRoundSayText(){return sayingLines('round')?'⏹ 発表を止める':'📢 組み合わせを発表';}
function tourSayRound(ri){
  if(!tour||!isAuthed)return;
  if(sayingLines('round'))stopLines('round');
  else if(typeof speechSynthesis==='undefined'){toast('⚠️ このブラウザは読み上げができません');return;}
  else if(raceRunning){toast('⚠️ レース中は発表できません（ラップの読み上げが止まるため）',4000);return;}
  else{sayLines(tRoundLines(ri),'round','all');toast('📢 '+tRoundLabel(tour.rounds[ri])+'の組み合わせを読み上げます',3000);}
  tRoundSayShow();
}
// The button follows the announcement (it ends, or a heat's call cuts it off).
function tRoundSayShow(){
  var b=document.getElementById('tRoundSayBtn'),t=b&&tRoundSayText();
  if(b&&b.textContent!==t)b.textContent=t;
}
setInterval(tRoundSayShow,500);
function tNextHeat(){
  var c=tour.cur;if(!c)return -1;
  return tour.rounds[c.r].heats.findIndex((x,i)=>i!==c.h&&!x.res);
}
function tNextLines(){
  var c=tour.cur,hi=tNextHeat();if(hi<0)return null;
  var h=tour.rounds[c.r].heats[hi];
  return ['次は、'+tHeatSay(c.r,hi)+'です。',tHere(h).map(id=>tSayName(id)+'さん').join('、')+'。','準備をお願いします。機体の電源は、前のヒートが終わってから入れてください。'];
}
// Said even with lap calls off (a button was pressed for it); what was
// being said is cut off.
function tSay(lines,chime){
  if(typeof speechSynthesis==='undefined'){toast('⚠️ このブラウザは読み上げができません');return;}
  sayLines(lines,undefined,chime);
}
function tourCall(ri,hi){if(!tour||!isAuthed)return;var L=tCallLines(ri,hi);tSay(L,'call');toast('📢 '+L.join(' '),5000);}
function tourCallNext(){
  if(!tour||!tour.cur||!isAuthed)return;
  var L=tNextLines();
  if(!L){toast('ℹ️ このラウンドは、このヒートで最後です');return;}
  tSay(L);toast('📢 '+L.join(' '),5000);
}

// ── This tournament's rules (for everyone watching, from its settings) ──
function tRulesHtml(open){
  var c=tour.cfg,hp=tour.pilots.filter(id=>tHcOf(id));
  var L=['<b>ライフ '+c.lives+'</b>：ヒートで上位 '+c.adv+' 人に入れないとライフ（●）が 1 減り、0 で敗退です。',
    '1 ヒートは <b>'+c.size+' 人まで</b>、<b>'+tRaceTxt()+'</b>。順位は '+TOUR_RULES.laps+' の順で決めます。'];
  if(hp.length)L.push('<b>ハンデ</b>：'+hp.map(id=>esc(tName(id))+'（−'+tHcOf(id)+'・ライフ '+tStartLives(id)+' から）').join('、')+'。');
  L.push(c.quals?'<b>予選 '+c.quals+' 回</b>：全員が飛び、'+TOUR_RULES[c.rule]+'で順位（シード）を決めます。':'<b>予選なし</b>：'+(c.pair==='man'?'登録の順':'ランダム')+'で組み合わせます。');
  L.push('本戦はライフが同じ人どうしでヒートを組みます。残りが 1 ヒート分になったら<b>決勝</b>。');
  L.push('飛べない人は<b>欠場</b>（ライフ −1）。残りが勝ち上がり人数以下のヒートは、レースなしで<b>不戦勝</b>になることがあります。');
  L.push('コース間違いなどは、結果を決めるときに<b>減点</b>（−1 周ずつ）、またはそのヒートの<b>最下位</b>にすることがあります。');
  L.push('最終順位は決勝の着順、そのあとは敗退が遅かった順（同じラウンドで敗退した人は、そのヒートの着順・周回・タイムの順）です。');
  return '<div class="card"><details'+(open?' open':'')+'><summary class="res-head" style="cursor:pointer"><b>📖 この大会のルール</b><span class="res-muted">'+esc(tour.name)+'</span></summary>'
    +'<ul class="tr-step" style="margin:8px 0 0 18px;padding:0;line-height:1.8">'+L.map(x=>'<li>'+x+'</li>').join('')+'</ul></details></div>';
}

// ── How to run it (a short guide under the tournament) ─────────────────
function tGuideHtml(){
  var li=a=>'<ol style="margin:6px 0 0 18px;padding:0;line-height:1.7">'+a.map(x=>'<li>'+x+'</li>').join('')+'</ol>';
  return '<div class="card"><details><summary class="res-head" style="cursor:pointer"><b>📋 運営ガイド</b><span class="res-muted">大会の進め方とルール</span></summary>'
    +'<div class="tr-step" style="margin-top:8px"><b style="color:var(--tx)">進め方</b>'+li([
      '大会を作る：参加者・ライフ・1 ヒートの人数を選んで「大会を始める」。',
      '次のヒートの「📢 呼び出し」でパイロットを呼び、「▶ このヒートを開始」でレース画面に設定。',
      'レース画面の「📢 次の準備」で、次のヒートの人に準備してもらう。',
      'スタート → 全員ゴールしたらストップ →「結果を取り込む」。',
      '全部のヒートが終わると、次のラウンドが自動で組まれます。最後に「終了」→「結果を保存して終了」。'])
    +'<b style="color:var(--tx);display:block;margin-top:8px">ルール</b>'+li([
      'ヒートで上位に入れないとライフ −1、0 で敗退（ハンデの人は少ないライフから）。',
      '順位は 周回数 → トータルタイム → ベストラップ の順で決めます。',
      'ライフが同じ人どうしでヒートを組みます。残りが 1 ヒート分になったら決勝。'])
    +'<b style="color:var(--tx);display:block;margin-top:8px">困ったとき</b>'+li([
      'コース間違いなどの減点：「結果を取り込む」（または「クリア」）の画面で、その人の「−1周」か「最下位」。取り込んだあとは「⚖ 減点を直す」。',
      '取り込みを間違えた：「↩ 取り消す」で 1 回分戻せます（そのヒートは飛び直しになります）。',
      '組み合わせを変えたい：まだ飛んでいないヒートの 2 人を順にタップで入れ替え。',
      '同じ周波数の人がいる：「⚠ 同じ周波数 ▶ 変える」で空いているチャネルへ。',
      '来られない・飛べない人がいる：その人の「欠場」をタップ（ライフ −1）。もう一度タップで戻せます。レース画面に設定中のヒートも、スタート前なら付け外しできます（レース画面のパイロットも変わります）。残りの人数が勝ち上がり人数以下なら「✓ 不戦勝で決める」でレースなしで進めます。',
      'やり直したい：レース画面の「クリア」で「このヒートをやり直す」。そのあと、欠場にした人を戻すこともできます。「結果を取り込んで次のヒートへ」なら次のヒートがすぐ設定されます。',
      '混信を防ぐため、機体の電源は前のヒートが終わってから入れてもらう。'])
    +'</div></details></div>';
}

// ── Past tournaments on the SD card (tour_YYYYMMDD_HHMM.csv, "結果を保存して終了") ──
var TOUR_FILE=/^tour_(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)\.csv$/;
var tourPast={};          // file name -> parsed
var tourPastSel=null;     // the one shown
var tourPastBusy=false;
function tCsvRows(text){
  text=text.replace(/^﻿/,'');
  var rows=[],row=[],f='',q=false;
  for(var i=0;i<text.length;i++){
    var c=text[i];
    if(q){if(c==='"'){if(text[i+1]==='"'){f+='"';i++;}else q=false;}else f+=c;continue;}
    if(c==='"'){q=true;continue;}
    if(c===','){row.push(f);f='';continue;}
    if(c==='\r')continue;
    if(c==='\n'){row.push(f);rows.push(row.length===1&&row[0]===''?[]:row);row=[];f='';continue;}
    f+=c;
  }
  if(f!==''||row.length){row.push(f);rows.push(row);}
  return rows;
}
function tParseCsv(text,name){
  var t={name:'',cfg:'',standings:[],rounds:[]},sec=null,byRound={};
  tCsvRows(text).forEach(r=>{
    if(!r.length){sec=null;return;}
    if(r[0]==='大会'){t.name=r[1]||'';return;}
    if(r[0]==='設定'){t.cfg=r[1]||'';return;}
    if(r[0]==='順位'){sec='st';return;}
    if(r[0]==='ラウンド'){sec='h';return;}
    if(sec==='st')t.standings.push({name:r[1]||'',wins:+r[2]||0,losses:+r[3]||0,lives:+r[4]||0,start:+r[8]||0,hc:+r[9]||0,why:r[5]||'',lt:(r[6]||'').split(' ').filter(Boolean).map(Number),best:+r[7]||0});
    else if(sec==='h'){
      var rd=byRound[r[0]];if(!rd){rd=byRound[r[0]]={name:r[0],heats:[]};t.rounds.push(rd);}
      var hi=(+r[1]||1)-1;(rd.heats[hi]=rd.heats[hi]||[]).push({name:r[3]||'',laps:+r[4]||0,total:+r[5]||0,best:+r[6]||0,mark:r[7]||'',lt:(r[8]||'').split(' ').filter(Boolean).map(Number),pn:r[9]||''});
    }
  });
  var m=TOUR_FILE.exec(name);t.when=m?m[1]+'/'+m[2]+'/'+m[3]+' '+m[4]+':'+m[5]:'';
  t.heatCount=t.rounds.reduce((a,rd)=>a+rd.heats.filter(Boolean).length,0);
  return t;
}
function tourFiles(){
  return (typeof sdFileList!=='undefined'&&sdFileList?sdFileList:[]).filter(f=>TOUR_FILE.test(f.name)).sort((a,b)=>a.name<b.name?1:a.name>b.name?-1:0);
}
async function tourPastFetch(name){
  var r=await fetch('/api/sd/file?path='+encodeURIComponent('/'+name));
  if(!r.ok)throw new Error('read');
  return tourPast[name]=tParseCsv(await r.text(),name);
}
function renderTourFiles(){
  var el=document.getElementById('tourFilesList');if(!el)return;
  var files=tourFiles(),cnt=document.getElementById('tourFilesCount');
  if(cnt)cnt.textContent=files.length?files.length+' 件':'';
  if(!files.length){el.innerHTML='<p class="res-muted">保存された大会はありません（大会タブの最終順位で「終了」→「結果を保存して終了」）</p>';return;}
  var missing=[];
  el.innerHTML=files.map(f=>{
    var t=tourPast[f.name];if(!t)missing.push(f.name);
    var w=TOUR_FILE.exec(f.name);
    return '<div class="res-item'+(f.name===tourPastSel?' on':'')+'" onclick="openTourFile(\''+f.name+'\')"><div class="no">🏆</div><div class="mid">'
      +'<div class="t">'+w[1]+'/'+w[2]+'/'+w[3]+' '+w[4]+':'+w[5]+(t&&t.standings[0]?'　🥇 '+esc(t.standings[0].name):'')+'</div><div>'
      +(t?(t.name?'<span class="res-chip">'+esc(t.name)+'</span>':'')+'<span class="res-chip">'+t.standings.length+'人</span><span class="res-chip">'+t.heatCount+' ヒート</span>'
        :'<span class="res-muted">'+(raceRunning?'レース中は読み込みません':'読み込み中…')+'</span>')
      +'</div></div><div class="res-muted">›</div></div>';
  }).join('');
  if(missing.length&&!raceRunning&&!tourPastBusy){
    tourPastBusy=true;
    (async()=>{try{for(var n of missing){if(raceRunning)break;try{await tourPastFetch(n);}catch(e){}}}finally{tourPastBusy=false;}renderTourFiles();})();
  }
}
async function openTourFile(name){
  var box=document.getElementById('tourFileDetail');if(!box)return;
  if(raceRunning&&!tourPast[name]){toast('レース中は読み込めません');return;}
  if(tourPastSel!==name){tourPastRound=0;tourPastOpen={};}
  tourPastSel=name;renderTourFiles();box.style.display='';
  if(!tourPast[name]){
    box.innerHTML='<p class="res-muted">読み込み中…</p>';
    try{await tourPastFetch(name);}catch(e){box.innerHTML='<p class="res-muted">⚠ 読み込めませんでした</p>';return;}
  }
  var t=tourPast[name];
  var h='<div class="res-head" style="flex-wrap:wrap;gap:6px"><b>🏆 '+esc(t.name||'大会')+'</b><span class="res-muted">'+esc(t.when)+'</span><span style="flex:1"></span>'
    +'<button class="btn-secondary res-btn" onclick="downloadSdFile(\'/'+name+'\')">⬇ CSV</button>'
    +'<button class="btn-secondary res-btn" onclick="tourImgOpen(\''+name+'\')">🖼 画像</button>'
    +'<button class="btn-secondary res-btn" onclick="closeTourFile()">✕</button></div>'
    +(t.cfg?'<div class="res-muted">'+esc(t.cfg)+'</div>':'')
    +'<div class="res-head" style="margin:12px 0 6px"><b>最終順位</b><span class="res-muted">'+t.standings.length+' 人・'+t.heatCount+' ヒート</span></div>'
    +tStandHtml(t.standings.map(p=>({name:esc(p.name)+(p.hc?' <span class="tr-hc">ハンデ −'+p.hc+'</span>':''),wins:p.wins,losses:p.losses,why:p.why,lt:p.lt,best:p.best,lives:p.lives,start:p.start})));
  if(t.rounds.length)h+='<div class="res-head" style="margin:14px 0 6px"><b>ヒートの振り返り</b><span class="res-muted" style="white-space:normal">行をタップでラップ</span></div><div id="tpRounds"></div>';
  box.innerHTML=h;
  if(t.rounds.length){if(!(tourPastRound>=0&&tourPastRound<t.rounds.length))tourPastRound=0;renderTourPastRound();}
  box.scrollIntoView({behavior:'smooth',block:'start'});
}
// The SD tournament's heats, one round at a time (as on the tournament tab).
var tourPastRound=0,tourPastOpen={};
var tourLiveRound=-1,tourLiveN=0,tourLiveOpen={};   // the same, under this tournament's final standings (-1: the final)
function tPastRoundName(n){return n.replace(/^R(\d+)$/,'ラウンド $1');}
function tPastMark(m){if(m==='欠場')return '<span class="tr-out">欠場</span>';return m==='勝ち上がり'||m==='不戦勝'?'<span class="tr-adv">'+(m==='不戦勝'?'不戦勝':'✓')+'</span>':m==='ライフ-1'?'<span class="tr-out">−1</span>':'';}
function renderTourPastRound(live){
  var el=document.getElementById(live?'tpLive':'tpRounds'),t=live?(tour&&tLivePast()):tourPast[tourPastSel];if(!el||!t||!t.rounds.length)return;
  // At first (or out of range): the round now.
  // and when a new round has begun, that round
  if(live&&(t.rounds.length!==tourLiveN||!(tourLiveRound>=0&&tourLiveRound<t.rounds.length))){tourLiveRound=t.rounds.length-1;tourLiveN=t.rounds.length;}
  var cur=live?tourLiveRound:tourPastRound,opn=live?tourLiveOpen:tourPastOpen,vR=live?'tourLiveRound':'tourPastRound',vO=live?'tourLiveOpen':'tourPastOpen',re='renderTourPastRound('+(live?'true':'')+')';
  var rd=t.rounds[cur];
  var h='<div class="tr-steps">'+t.rounds.map((x,i)=>'<span class="'+(i===cur?'now':'done')+'" style="cursor:pointer" onclick="'+vR+'='+i+';'+re+'">'+esc(x.name)+'</span>').join('')+'</div>';
  // A picture of this round, or of one heat (the 🖼 dialog, already set).
  var sdArg=live?'null':'tourPastSel',img=(k,hi)=>'tourImgOpen('+sdArg+',{kind:\''+k+'\',ri:'+cur+',hi:'+hi+'})';
  var nf=rd.heats.filter(Boolean).length;
  h+='<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px"><span class="tr-step" style="flex:1">'+esc(tPastRoundName(rd.name))+'：'+(live?rd.heats.length+' ヒート'+(nf<rd.heats.length?'（終了 '+nf+'）':''):nf+' ヒート')+'</span>'
    +'<button class="btn-secondary" style="font-size:12px;padding:4px 10px;white-space:nowrap" onclick="'+img('round',0)+'">🖼 このラウンドを画像に</button></div>';
  h+=rd.heats.map((hh,hi)=>{
    if(!hh)return live?tReviewWaitHtml(cur,hi,img):'';
    return '<div class="tr-heat"><div class="h"><b>'+(rd.name==='決勝'?'決勝':'ヒート '+(hi+1))+'</b>'+(hh.some(x=>x.mark==='不戦勝')?'<span class="tr-tag">レースなし</span>':'')+'<span style="flex:1"></span><button class="btn-secondary" style="font-size:12px;padding:3px 8px" title="このヒートを画像にします" onclick="'+img('heat',hi)+'">🖼 画像</button></div>'
      +hh.map((x,i)=>{var k=cur+'/'+hi+'/'+i,open=opn[k];
        return '<div class="tr-p"'+(x.lt.length?' style="cursor:pointer" onclick="'+vO+'[\''+k+'\']=!'+vO+'[\''+k+'\'];'+re+'"':'')+'><span class="tr-ch">'+(x.mark==='不戦勝'||x.mark==='欠場'?'—':(i+1)+' 位')+'</span><span>'+esc(x.name)+(x.lt.length?' <span class="res-muted">'+(open?'▾':'▸')+'</span>':'')+'</span>'
          +'<span class="tr-step">'+(x.mark==='不戦勝'||x.mark==='欠場'?'':x.laps+' 周 '+(x.pn?'<b class="tr-out">'+esc(x.pn)+'</b> ':'')+(x.laps?fmt(x.total):'')+(x.best?'・最速 '+fmt(x.best):''))+'</span><span>'+tPastMark(x.mark)+'</span></div>'
          +(open?'<div class="tr-step" style="padding:2px 0 6px 72px;line-height:1.7">'+x.lt.map((ms,j)=>(j+1)+' 周 '+fmt(ms)+(ms===x.best?' 🏁':'')).join('<br>')+'</div>':'');
      }).join('')+'</div>';
  }).join('');
  el.innerHTML=h;
}
// A heat of this tournament not flown yet, in the review: its pilots (the
// channel, lives, 欠場) and where it stands.
function tReviewWaitHtml(ri,hi,img){
  var r=tour&&tour.rounds[ri],h=r&&r.heats[hi];if(!h)return '';
  var cur=tIsCur(ri,hi),next=ri===tour.rounds.length-1&&r.heats.findIndex(x=>!x.res)===hi;
  return '<div class="tr-heat"><div class="h"><b>'+(r.kind==='final'?'決勝':'ヒート '+(hi+1))+'</b><span class="tr-tag'+(cur||next?' next':'')+'">'+(cur?'レース画面に設定中':next?'次':'待ち')+'</span><span style="flex:1"></span><button class="btn-secondary" style="font-size:12px;padding:3px 8px" title="このヒートの組み合わせを画像にします" onclick="'+img('heat',hi)+'">🖼 画像</button></div>'
    +h.pilots.map(id=>{var f=tFreq(id),ab=tAbs(h,id);return '<div class="tr-p"'+(ab?' style="opacity:.55"':'')+'><span class="tr-ch vc" title="'+(f?f+' MHz':'')+'">'+tChan(f)+'</span><span>'+tDot(id)+esc(tName(id))+tHc(id)+'</span><span>'+(r.kind==='qual'?'':tLife(tour.lives[id],tour.cfg.lives))+'</span><span>'+(ab?'<span class="tr-out">欠場</span>':'')+'</span></div>';}).join('')+'</div>';
}
function closeTourFile(){tourPastSel=null;var b=document.getElementById('tourFileDetail');if(b)b.style.display='none';renderTourFiles();}

// ── A tournament as a picture (to hand out): the standings and every heat,
// white with black text, as few PNGs as fit: the results on A4 pages (to
// print), the lineup a phone's width (at most 6000 px high: under what a
// phone's browser can draw, and under 2 MB), saved to the card as
// tour_YYYYMMDD_HHMM.png (_2, _3 … for more pages).
// The page: set for each picture (tImgPage): A4 for the results, a phone's
// width for the lineup.
var TIMG_W=1654,TIMG_MAXH=2339,TIMG_PAD=60,TIMG_FIXED=true,TIMG_FONT='"Hiragino Sans","Noto Sans JP","Yu Gothic",Meiryo,sans-serif';
// The same shape from this tournament or a CSV on the card.
function tImgModel(sdName){
  if(sdName){var t=tourPast[sdName];return t&&{name:t.name||'大会',when:t.when,cfg:t.cfg,standings:t.standings,rounds:t.rounds};}   // standings: {name, hc, why, lives, start, wins, losses}
  var hn=tHcList(),d=new Date(tour.created||Date.now());
  return {live:1,name:tour.name,when:tour.day||d.getFullYear()+'/'+pad(d.getMonth()+1,2)+'/'+pad(d.getDate(),2),
    cfg:tCfgText()+(hn.length?'（ハンデ：'+hn.join('、')+'）':'')+'・予選 '+(tour.cfg.quals?tour.cfg.quals+' 回（'+TOUR_RULES[tour.cfg.rule]+'）':'なし'),
    standings:tour.final.map(id=>{var w=tWhy(id);return {name:tName(id),hc:tHcOf(id),why:w.t,lives:tour.lives[id]||0,start:tStartLives(id),wins:tour.wins[id]||0,losses:tour.losses[id]||0};}),
    rounds:tLivePast().rounds};
}
// a lap for the picture: seconds under a minute (8.393), else 1:02.345
function tImgLap(ms){return ms<60000?(ms/1000).toFixed(3):fmt(ms);}
// A pilot's laps as lines of "1) 20.230" that fit maxW (the best one bold).
function tPenShort(z){return z.pn?'('+z.pn.replace('減点','').replace('周','').replace('扱い','')+')':'';}   // "2周(−1)"
function tImgLapLines(z,px,maxW){var lt=z.lt||[];if(!lt.length)return [];var c=document.createElement('canvas').getContext('2d'),L=[[]],w=0;
  lt.forEach((ms,j)=>{var t={s:(j+1)+') '+tImgLap(ms),b:ms===z.best};c.font=tImgF(px,t.b);var tw=c.measureText(t.s+'　').width;if(w+tw>maxW&&L[L.length-1].length){L.push([]);w=0;}L[L.length-1].push(t);w+=tw;});return L;}
function tImgFit(g,s,w){s=String(s);if(g.measureText(s).width<=w)return s;while(s.length&&g.measureText(s+'…').width>w)s=s.slice(0,-1);return s+'…';}
// A4 portrait at 200 dpi, every page the same size (to print); or a phone
// (1080 wide, as long as it needs up to 6000 px).
function tImgPage(kind){if(kind==='a4'){TIMG_W=1654;TIMG_MAXH=2339;TIMG_PAD=60;TIMG_FIXED=true;TIMG_T=TIMG_A4;}else{TIMG_W=1080;TIMG_MAXH=6000;TIMG_PAD=48;TIMG_FIXED=false;TIMG_T=TIMG_LOOK;}}
function tImgF(px,b){return (b?'bold ':'')+px+'px '+TIMG_FONT;}
function tImgTxt(g,s,x,y,px,col,bold,al,mw){g.font=tImgF(px,bold);g.fillStyle=col||'#111';g.textAlign=al||'left';g.fillText(mw?tImgFit(g,s,mw):s,x,y);}
// A text cut into lines that fit w.
function tImgWrap(s,px,w,bold){var c=document.createElement('canvas').getContext('2d'),L=[''];c.font=tImgF(px,!!bold);
  // a closing mark stays on its line (no line starting with ）、。)
  for(var ch of s){if(c.measureText(L[L.length-1]+ch).width>w&&'）)、。」・'.indexOf(ch)<0)L.push('');L[L.length-1]+=ch;}return L;}
// The title block, as on both pictures.
// k: bigger for the phone's picture; the sub line wraps.
function tImgHead(title,sub,k){k=k||1;var P=TIMG_PAD,IW=TIMG_W-2*P,S=tImgWrap(sub,Math.round(24*k),IW),lh=Math.round(34*k);
  // a long title goes on two lines (at most), not cut
  var T=tImgWrap(title,Math.round(46*k),IW,true);if(T.length>2)T=[T[0],T.slice(1).join('')];var th=Math.round(62*k)*(T.length-1);
  return {h:Math.round(70*k)+th+S.length*lh+30,draw:(g,y)=>{T.forEach((t,i)=>tImgTxt(g,t,P,y+Math.round(52*k)+i*Math.round(62*k),Math.round(46*k),'#111',true,'left',IW));
    S.forEach((l,i)=>tImgTxt(g,l,P,y+Math.round(70*k)+th+(i+1)*lh-8,Math.round(24*k),'#555'));
    var yy=y+Math.round(70*k)+th+S.length*lh+8;g.fillStyle='#e3b341';g.fillRect(P,yy,IW,4);}};}
// Blocks: {h, draw(g, y)}; the pages are filled with them in order.
function tImgBlocks(m){
  var W=TIMG_W,P=TIMG_PAD,IW=W-2*P,B=[],F=tImgF,txt=tImgTxt;
  B.push(tImgHead('🏆 '+m.name+'　最終順位',(m.when?m.when+'　':'')+(m.cfg||'')));
  // the standings: one column up to 12, else two
  var S=m.standings,two=S.length>12,cw=two?(IW-30)/2:IW,rows=two?Math.ceil(S.length/2):S.length,RH=66;
  // the rule, wrapped
  var rule=tImgWrap('順位の決め方：'+TOUR_ORDER,20,IW);
  B.push({h:16+rule.length*28,draw:(g,y)=>rule.forEach((l,i)=>txt(g,l,P,y+30+i*28,20,'#555'))});
  var medal=['#c9971c','#8a939e','#b8743a'];
  for(var r0=0;r0<rows;r0++)(r=>{B.push({h:RH,draw:(g,y)=>{
    [r,two?r+rows:-1].forEach((i,c)=>{var p=S[i];if(!p)return;var x=P+c*(cw+30);
      if(i%2===0){g.fillStyle='#f4f5f7';g.fillRect(x,y,cw,RH-4);}
      txt(g,i===0?'優勝':(i+1)+' 位',x+12,y+30,24,medal[i]||'#111',true);
      var right=x+cw-12;
      txt(g,'勝 '+p.wins+'　負 '+p.losses,right,y+30,20,'#333',false,'right');
      var lw=p.start?p.start*20:0,lx=right-150-lw;
      for(var k=0;k<(p.start||0);k++){g.beginPath();g.arc(lx+k*20+8,y+23,7,0,7);g.fillStyle=k<p.lives?'#e5484d':'#d0d4da';g.fill();}
      txt(g,p.name,x+100,y+30,24,'#111',true,'left',lx-x-110-(p.hc?110:0));
      if(p.hc){g.font=F(24,true);var nw=Math.min(g.measureText(p.name).width,lx-x-220);g.strokeStyle='#c9971c';g.lineWidth=2;g.strokeRect(x+110+nw,y+9,96,28);txt(g,'ハンデ −'+p.hc,x+158+nw,y+30,17,'#a77a10',true,'center');}
      if(p.why)txt(g,p.why,x+100,y+56,18,'#555',false,'left',cw-112);
    });}});})(r0);
  B.push({h:24,draw:()=>{}});
  // every heat: four to a row, a row of cards at a time; under each pilot
  // the lap times (the best one bold)
  var cols=4,gap=16,cwH=(IW-gap*(cols-1))/cols,LH=30,LL=22;
  var lapLines=z=>tImgLapLines(z,15,cwH-58);
  var cardH=hh=>44+hh.reduce((a,z)=>a+LH+z.ll.length*LL+(z.ll.length?6:0),0);
  m.rounds.forEach(rd=>{
    var hs=rd.heats.map((hh,hi)=>({hh:hh,hi:hi})).filter(x=>x.hh&&x.hh.length);if(!hs.length)return;
    hs.forEach(x=>x.hh.forEach(z=>z.ll=z.mark==='不戦勝'||z.mark==='欠場'?[]:lapLines(z)));
    var nm=rd.name==='決勝'?'決勝':rd.name.replace(/^R(\d+)$/,'ラウンド $1');
    var title=t=>({h:54,keep:1,draw:(g,y)=>{txt(g,t,P,y+38,30,'#111',true);txt(g,hs.length+' ヒート',P+IW,y+38,20,'#777',false,'right');g.fillStyle='#ddd';g.fillRect(P,y+48,IW,2);}});
    B.push(title(nm));
    for(var s=0;s<hs.length;s+=cols)(row=>{
      var h=12+Math.max.apply(null,row.map(x=>cardH(x.hh)));
      B.push({h:h,cont:title(nm+'（つづき）'),draw:(g,y)=>{row.forEach((x,c)=>{
        var X=P+c*(cwH+gap),hh=x.hh,ch=cardH(hh),Y0=y+44;
        g.strokeStyle='#c9ced6';g.lineWidth=2;g.strokeRect(X,y,cwH,ch);
        txt(g,rd.name==='決勝'?'決勝':'ヒート '+(x.hi+1),X+12,y+30,21,'#111',true);
        if(hh.some(z=>z.mark==='不戦勝'))txt(g,'レースなし',X+cwH-12,y+30,16,'#777',false,'right');
        hh.forEach((z,i)=>{var Y=Y0+21,skip=z.mark==='不戦勝'||z.mark==='欠場';
          if(i){g.fillStyle='#eceef1';g.fillRect(X+8,Y0,cwH-16,1);}
          txt(g,skip?'—':String(i+1),X+14,Y,19,'#555',true);
          var mk=z.mark==='勝ち上がり'?['✓','#1a9e4a']:z.mark==='ライフ-1'?['−1','#e5484d']:z.mark==='欠場'?['欠場','#e5484d']:z.mark==='不戦勝'?['不戦勝','#1a9e4a']:null;
          var mw=mk?(mk[0].length>1?54:26):0;
          if(mk)txt(g,mk[0],X+cwH-10,Y,mk[0].length>1?16:20,mk[1],true,'right');
          var res=skip?'':z.laps+'周'+tPenShort(z)+' '+(z.laps?fmt(z.total):'');
          txt(g,res,X+cwH-14-mw,Y,17,'#333',false,'right');
          g.font=F(17,false);var rw=g.measureText(res).width;
          txt(g,z.name,X+44,Y,19,'#111',false,'left',cwH-44-rw-mw-26);
          Y0+=LH;
          z.ll.forEach(l=>{var lx=X+44;l.forEach(t=>{txt(g,t.s,lx,Y0+16,15,t.b?'#b07800':'#666',t.b);g.font=F(15,t.b);lx+=g.measureText(t.s+'　').width;});Y0+=LL;});
          if(z.ll.length)Y0+=6;
        });});}});
    })(hs.slice(s,s+cols));
    B.push({h:10,draw:()=>{}});
  });
  return B;
}
function tImgPages(B){
  var pages=[[]],h=TIMG_PAD,CONT=70;
  B.forEach((b,i)=>{
    // a round's title goes with its first heats, not alone at a page's foot
    var need=b.h+(b.keep&&B[i+1]?B[i+1].h:0);
    if(h+need>TIMG_MAXH-TIMG_PAD-40&&pages[pages.length-1].length){
      pages.push([]);h=TIMG_PAD+CONT;
      // a round going on from the page before: its name again
      if(b.cont){pages[pages.length-1].push(b.cont);h+=b.cont.h;}
    }
    pages[pages.length-1].push(b);h+=b.h;
  });
  return pages;
}
function tImgDraw(name,pages,pi){
  var hs=TIMG_FIXED?TIMG_MAXH:pages[pi].reduce((a,b)=>a+b.h,0)+TIMG_PAD*2+(pi?70:0)+40;
  var cv=document.createElement('canvas');cv.width=TIMG_W;cv.height=hs;
  var g=cv.getContext('2d');g.fillStyle=TIMG_T.bg;g.fillRect(0,0,cv.width,cv.height);g.textBaseline='alphabetic';
  var y=TIMG_PAD;
  if(pi){g.font='bold 28px '+TIMG_FONT;g.fillStyle=TIMG_T.fg;g.textAlign='left';g.fillText(tImgFit(g,'🏆 '+name+'（つづき '+(pi+1)+' / '+pages.length+'）',TIMG_W-2*TIMG_PAD),TIMG_PAD,y+36);y+=70;}
  pages[pi].forEach(b=>{b.draw(g,y);y+=b.h;});
  g.font='16px '+TIMG_FONT;g.fillStyle=TIMG_T.muted;g.textAlign='right';
  g.fillText('FPV C5 Lap Timer'+(pages.length>1?'　'+(pi+1)+' / '+pages.length:''),TIMG_W-TIMG_PAD,hs-20);
  return cv;
}
// ── The look of the phone pictures: a pale band on top, pale blue heads ──
var TIMG_LOOK={bg:'#ffffff',fg:'#1b2430',sub:'#4f5b6b',muted:'#8a96a6',line:'#edf1f6',card:'#ffffff',cardLine:'#dbe3ee',stripe:'#f5f8fc',
  band:'#eaf1fb',bandFg:'#1b2a41',bandMuted:'#66778f',chipBg:'#ffffff',chipFg:'#3a5f9e',
  accent:'#e1ebf9',headFg:'#24457d',ruleHead:'#4a74bd',rulesBg:'#f5f8fc',ch:'#3a6fc4',chBg:'#edf3fc',chFg:'#2f62b5',
  life:'#ec6a6e',lifeOff:'#dde3ec',best:'#b5800f',lap:'#6b7685',ok:'#2f9e5b',ng:'#e0565a'};
var TIMG_A4={bg:'#ffffff',fg:'#111418',muted:'#999999'};
var TIMG_T=TIMG_LOOK;
function tImgRR(g,x,y,w,h,r){g.beginPath();g.moveTo(x+r,y);g.arcTo(x+w,y,x+w,y+h,r);g.arcTo(x+w,y+h,x,y+h,r);g.arcTo(x,y+h,x,y,r);g.arcTo(x,y,x+w,y,r);g.closePath();}
// A Japanese text cut at the ends of phrases (after a particle, a mark or a
// word in hiragana), not inside a word: a word longer than the line is cut
// as before.
function tImgSegs(s){
  var S=[],cur='',A=[...s],hira=c=>/[ぁ-ゟ]/.test(c||''),open='（(「『【',close='）)、。，．」』】・：',part='はがをにでとのもへや';
  A.forEach((ch,i)=>{var p=A[i-1],pp=A[i-2],brk=false;
    if(cur){
      if(open.indexOf(ch)>=0||ch==='→')brk=true;
      else if(p&&close.indexOf(p)>=0&&close.indexOf(ch)<0)brk=true;
      else if(p===' '&&ch!==' '&&(hira(pp)||close.indexOf(pp)>=0))brk=true;   // "→ ベストラップ" stays together
      else if(hira(p)&&!hira(ch)&&ch!==' '&&ch!=='ー'&&close.indexOf(ch)<0){
        // before a kanji only after a particle or a longer hiragana run (not 勝ち|上がり)
        var run=0;for(var j=i-1;j>=0&&hira(A[j]);j--)run++;
        brk=!/[一-鿿]/.test(ch)||run>=2||part.indexOf(p)>=0;
      }
    }
    if(brk){S.push(cur);cur='';}cur+=ch;});
  if(cur)S.push(cur);return S;
}
function tImgWrapJ(s,px,w,bold){
  var c=document.createElement('canvas').getContext('2d'),L=[''],fits=t=>c.measureText(t.replace(/ +$/,'')).width<=w;c.font=tImgF(px,!!bold);
  tImgSegs(s).forEach(sg=>{
    var cur=L[L.length-1];
    if(fits(cur+sg)){L[L.length-1]=cur+sg;return;}
    if(cur)L.push(sg=sg.replace(/^ +/,''));else L[L.length-1]=sg;
    if(!fits(L[L.length-1])){var P=tImgWrap(L.pop(),px,w,bold);P.forEach(x=>L.push(x));}
  });
  return L.map(x=>x.replace(/ +$/,'')).filter((x,i,a)=>x||a.length===1);
}
// The settings as short tags.
function tImgChips(src){
  if(src.live){var c=tour.cfg,rt=src.r?tRaceOf(src.r.kind).t:tRaceTxt(),hn=tHcList().length;   // no src.r: the whole tournament's
    return ['ライフ '+c.lives,c.pair==='man'?'登録の順':c.pair==='rand'?'ランダム':'','1 ヒート '+c.size+' 人','上位 '+c.adv+' 人が勝ち上がり',rt,c.quals?'予選 '+c.quals+' 回':'',hn?'ハンデ '+hn+' 人':''].filter(Boolean);}
  return String(src.cfg||'').replace(/（(ハンデ：[^）]*)）/,'・$1').split('・').filter(Boolean);
}
function tImgWhen(name){var n=tImgNow();return (String(name).indexOf(n.slice(0,10))>=0?n.slice(11):n)+' 時点';}
// The phone pictures' title: the tournament (and when) small, the title big
// on one line (its tail smaller), the settings as tags.
function tImgHeadP(kick,main,tail,chips,right){
  var T=TIMG_T,P=TIMG_PAD,IW=TIMG_W-2*P,c=document.createElement('canvas').getContext('2d');
  // the tournament's name and the title the same size (smaller for a long one)
  c.font=tImgF(22,false);var rw=right?c.measureText(right).width+24:0;
  var px=44,tp=()=>Math.round(px*.6),w=(t,z)=>{c.font=tImgF(z,true);return c.measureText(t).width;},
    wid=()=>w(main,px)+(tail?12+w(tail,tp()):0);
  while(px>32&&(wid()>IW||w(kick,px)>IW-rw))px-=2;var two=wid()>IW;
  var cpx=24,chh=44,R=[[]],x=0;c.font=tImgF(cpx,true);
  chips.forEach(s=>{var cw=Math.min(IW,c.measureText(s).width+30);if(x+cw>IW&&R[R.length-1].length){R.push([]);x=0;}R[R.length-1].push({s:s,w:cw,x:x});x+=cw+8;});
  if(!chips.length)R=[];
  var lh=Math.round(px*1.3),ch=px+lh+(two?tp()+12:0)+(R.length?26+R.length*(chh+10)-10:0);
  var bandEnd=ch+34,h=bandEnd+30;
  return {h:h,draw:(g,y)=>{
    g.fillStyle=T.band;g.fillRect(0,y-P,TIMG_W,bandEnd+P);
    var yy=y+px;
    tImgTxt(g,kick,P,yy,px,T.bandFg,true,'left',IW-rw);
    if(right)tImgTxt(g,right,P+IW,yy,22,T.bandMuted,false,'right');
    yy+=lh;
    tImgTxt(g,main,P,yy,px,T.headFg,true,'left',IW);
    if(tail){if(two){yy+=tp()+12;tImgTxt(g,tail,P,yy,tp(),T.headFg,true);}else{tImgTxt(g,tail,P+w(main,px)+12,yy,tp(),T.headFg,true);}}
    if(R.length){yy+=26;R.forEach(r=>{r.forEach(o=>{g.fillStyle=T.chipBg;tImgRR(g,P+o.x,yy,o.w,chh,chh/2);g.fill();tImgTxt(g,o.s,P+o.x+15,yy+31,cpx,T.chipFg,true,'left',o.w-28);});yy+=chh+10;});}
  }};
}
// This tournament's rules, short, for the picture: [label, text].
function tImgRules(){
  var c=tour.cfg,hp=tour.pilots.filter(id=>tHcOf(id)),R=[];
  R.push(['ライフ '+c.lives,'ヒートで上位 '+c.adv+' 人に入れないと ● が 1 つ減り、0 で敗退。']);
  R.push(['ヒート','1 ヒート '+c.size+' 人まで・'+tRaceTxt()+'。順位は '+TOUR_RULES.laps+' の順。']);
  if(hp.length)R.push(['ハンデ',hp.map(id=>tName(id)+'（−'+tHcOf(id)+'・ライフ '+tStartLives(id)+' から）').join('、')+'。']);
  R.push(c.quals?['予選 '+c.quals+' 回','全員が飛び、'+TOUR_RULES[c.rule]+'でシードを決めます。']:['組み合わせ','予選なし。'+(c.pair==='man'?'登録の順':'ランダム')+'で組みます。']);
  R.push(['本戦','ライフが同じ人どうしで組み、残りが 1 ヒート分になったら決勝。']);
  R.push(['欠場','飛べない人はライフ −1。残りが勝ち上がり人数以下のヒートは、レースなしで不戦勝になることも。']);
  R.push(['最終順位','決勝の着順、そのあとは敗退が遅かった順（同じラウンドで敗退した人は、そのヒートの着順・周回・タイムの順）。']);
  return R;
}
function tImgRulesBlock(){
  var T=TIMG_T,P=TIMG_PAD,IW=TIMG_W-2*P,R=tImgRules(),px=25,lh=37,pd=26,c=document.createElement('canvas').getContext('2d');c.font=tImgF(px,true);
  var lw=Math.max.apply(null,R.map(r=>c.measureText(r[0]).width))+26,tw=IW-2*pd-lw;
  var L=R.map(r=>({k:r[0],t:tImgWrapJ(r[1],px,tw)})),h=pd*2+40+L.reduce((a,r)=>a+r.t.length*lh+10,0)-10;
  return {h:h+26,draw:(g,y)=>{
    g.fillStyle=T.rulesBg;tImgRR(g,P,y,IW,h,18);g.fill();
    tImgTxt(g,'ルール',P+pd,y+pd+22,21,T.ruleHead,true);
    var yy=y+pd+40;
    L.forEach(r=>{tImgTxt(g,r.k,P+pd,yy+27,px,T.fg,true);r.t.forEach((l,i)=>tImgTxt(g,l,P+pd+lw,yy+27+i*lh,px,T.sub));yy+=r.t.length*lh+10;});
  }};
}
// ── Phone-sized pictures: a round, one heat, the standings for SNS ───────
function tImgRoundName(n){return n==='決勝'?'決勝':String(n).replace(/^R(\d+)$/,'ラウンド $1');}
function tImgTag(n){var q=/^予選 (\d+)$/.exec(n),r=/^R(\d+)$/.exec(n);return n==='決勝'?'f':q?'q'+q[1]:r?'r'+r[1]:'x';}
// A round to draw. From a saved tournament (m: tImgModel(sdName)): its
// heats' results. From this one: heats flown show their result, the others
// their pilots with channel, lives and handicap.
function tImgSrcM(m,ri){var rd=m&&m.rounds[ri];if(!rd)return null;
  var hs=rd.heats.map((hh,hi)=>hh&&hh.length?{no:hi+1,rows:hh,bye:hh.some(z=>z.mark==='不戦勝')}:null).filter(Boolean);
  return {name:m.name,cfg:m.cfg,rn:tImgRoundName(rd.name),tag:tImgTag(rd.name),final:rd.name==='決勝',sub:hs.length+' ヒート',heats:hs};}
function tImgSrcLive(ri){var r=tour.rounds[ri];if(!r)return null;var lp=tLivePast().rounds[ri],n=tRoundName(r);
  return {live:1,r:r,name:tour.name,cfg:tCfgText(),rn:tImgRoundName(n),tag:tImgTag(n),final:r.kind==='final',
    sub:r.heats.length+' ヒート・'+(r.kind==='main'?'上位 '+tour.cfg.adv+' 人が勝ち上がり':r.kind==='qual'?TOUR_RULES[tour.cfg.rule]+'で順位':'着順で最終順位'),
    heats:r.heats.map((h,hi)=>({no:hi+1,h:h,rows:h.res?lp.heats[hi]:null,bye:!!h.bye}))};}
// One heat's card, cw wide.
function tImgCard(src,x,cw){
  var T=TIMG_T,LH=58,TH=66,LL=32,txt=tImgTxt,rows=x.rows,list=rows||x.h.pilots;
  var ll=rows?rows.map(z=>z.mark==='不戦勝'||z.mark==='欠場'?[]:tImgLapLines(z,22,cw-80)):[];
  var ch=TH+list.length*LH+ll.reduce((a,l)=>a+l.length*LL+(l.length?8:0),0)+14;
  // the heat's own "top N" only where it is not the round's
  var adv=!rows&&src.r&&src.r.kind==='main'?tHeatAdv(x.h):0,tag=rows?(x.bye?'不戦勝':'終了'):adv&&adv!==tour.cfg.adv?'上位 '+adv+' 人':'';
  return {h:ch,draw:(g,X,y)=>{
    g.fillStyle=T.card;tImgRR(g,X,y,cw,ch,18);g.fill();
    g.save();tImgRR(g,X,y,cw,ch,18);g.clip();g.fillStyle=T.accent;g.fillRect(X,y,cw,TH-14);g.restore();
    if(T.cardLine){g.strokeStyle=T.cardLine;g.lineWidth=2;tImgRR(g,X+1,y+1,cw-2,ch-2,17);g.stroke();}
    txt(g,src.final?'決勝':'ヒート '+x.no,X+22,y+36,26,T.headFg,true);
    if(tag)txt(g,tag,X+cw-20,y+35,20,T.bandMuted,true,'right');
    var Y0=y+TH;
    list.forEach((z,i)=>{var Y=Y0+40;
      if(i){g.fillStyle=T.line;g.fillRect(X+16,Y0,cw-32,2);}
      if(rows){
        var mk=z.mark,skip=mk==='不戦勝'||mk==='欠場',m2=mk==='勝ち上がり'?['✓',T.ok]:mk==='ライフ-1'?['−1',T.ng]:mk==='欠場'?['欠場',T.ng]:mk==='不戦勝'?['不戦勝',T.ok]:null,mw=m2?(m2[0].length>2||m2[0]==='欠場'?84:52):0;
        txt(g,skip?'—':String(i+1),X+22,Y,30,T.muted,true);
        if(m2)txt(g,m2[0],X+cw-18,Y,m2[0].length>1?28:32,m2[1],true,'right');
        var rs=skip?'':z.laps+'周'+tPenShort(z)+' '+(z.laps?fmt(z.total):'');txt(g,rs,X+cw-24-mw,Y,24,T.sub,false,'right');
        g.font=tImgF(24,false);txt(g,z.name,X+62,Y,30,T.fg,true,'left',cw-96-g.measureText(rs).width-mw);
        Y0+=LH;
        ll[i].forEach(l=>{var lx=X+62;l.forEach(t=>{txt(g,t.s,lx,Y0+20,22,t.b?T.best:T.lap,t.b);g.font=tImgF(22,t.b);lx+=g.measureText(t.s+'　').width;});Y0+=LL;});
        if(ll[i].length)Y0+=8;
        return;
      }
      // not flown: channel, name (handicap), lives; absent marked
      var id=z,ab=tAbs(x.h,id),lv=src.r.kind==='qual'?tStartLives(id):tour.lives[id],mx=tour.cfg.lives,cn=tChan(tFreq(id));
      g.font=tImgF(28,true);var cwid=Math.max(64,g.measureText(cn).width+24);g.fillStyle=ab?T.line:T.chBg;tImgRR(g,X+18,Y-33,cwid,44,10);g.fill();txt(g,cn,X+18+cwid/2,Y-1,28,ab?T.muted:T.chFg,true,'center');
      var dw=mx*26,dx=X+cw-20-dw;
      if(ab)txt(g,'欠場',X+cw-20,Y,28,T.ng,true,'right');
      else for(var q=0;q<mx;q++){g.beginPath();g.arc(dx+q*26+10,Y-11,10,0,7);g.fillStyle=q<lv?T.life:T.lifeOff;g.fill();}
      var hc=tHcOf(id),nx=X+104,nmW=(ab?X+cw-110:dx-18)-nx-(hc?100:0);
      txt(g,tName(id),nx,Y,31,ab?T.muted:T.fg,true,'left',nmW);
      if(hc){g.font=tImgF(31,true);var nw=Math.min(g.measureText(tName(id)).width,nmW);txt(g,'ハンデ−'+hc,nx+nw+10,Y,22,T.best,true);}
      Y0+=LH;
    });
  }};
}
function tImgNow(){var d=new Date();return d.getFullYear()+'/'+pad(d.getMonth()+1,2)+'/'+pad(d.getDate(),2)+' '+pad(d.getHours(),2)+':'+pad(d.getMinutes(),2);}
// A round (two heats to a row; before or while it is flown, with this
// tournament's rules to hand out), or one heat of it (only: its index).
function tImgRoundBlocks(src,only){
  var T=TIMG_T,P=TIMG_PAD,IW=TIMG_W-2*P,B=[],txt=tImgTxt;
  var hs=only!=null?src.heats.filter(x=>x.no===only+1):src.heats,done=hs.every(x=>x.rows);
  var main=only!=null?(src.final?'決勝':src.rn+'・ヒート '+(only+1)):src.rn;
  B.push(tImgHeadP('🏆 '+src.name,main,done?'の結果':'の組み合わせ',tImgChips(src),src.live?tImgWhen(src.name):''));
  if(src.live&&!done&&only==null)B.push(tImgRulesBlock());
  var cols=only!=null?1:2,gap=20,cw=(IW-gap*(cols-1))/cols;
  var sec=t=>({h:56,keep:1,draw:(g,y)=>{txt(g,t,P,y+32,22,T.sub,true,'left',IW);g.fillStyle=T.line;g.fillRect(P,y+44,IW,2);}});
  if(only==null)B.push(sec(src.sub));
  for(var s0=0;s0<hs.length;s0+=cols)(row=>{
    var cards=row.map(x=>tImgCard(src,x,cw));
    B.push({h:20+Math.max.apply(null,cards.map(c=>c.h)),cont:only==null?sec(src.rn+'（つづき）'):null,draw:(g,y)=>cards.forEach((c,i)=>c.draw(g,P+i*(cw+gap),y))});
  })(hs.slice(s0,s0+cols));
  return B;
}
// The standings in big letters for a phone (SNS), then the final.
function tImgSnsBlocks(m){
  var T=TIMG_T,P=TIMG_PAD,IW=TIMG_W-2*P,B=[],txt=tImgTxt,medal=['#d4a017','#9aa4af','#c07a3e'];
  B.push(tImgHeadP('🏆 '+m.name,'最終順位','',m.live?tImgChips({live:1}):tImgChips({cfg:m.cfg}),m.when&&String(m.name).indexOf(m.when)<0?m.when:''));
  m.standings.forEach((p,i)=>{var W=p.why?tImgWrapJ(p.why,24,IW-180):[],RH=74+W.length*34+(W.length?8:0);B.push({h:RH,draw:(g,y)=>{
    if(i%2===0){g.fillStyle=T.stripe;tImgRR(g,P,y,IW,RH-8,14);g.fill();}
    txt(g,i===0?'優勝':(i+1)+' 位',P+20,y+47,30,medal[i]||T.fg,true);
    var right=P+IW-20;txt(g,'勝 '+p.wins+'　負 '+p.losses,right,y+48,27,T.sub,false,'right');
    var lw=(p.start||0)*28,lx=right-190-lw;
    for(var q=0;q<(p.start||0);q++){g.beginPath();g.arc(lx+q*28+11,y+37,11,0,7);g.fillStyle=q<p.lives?T.life:T.lifeOff;g.fill();}
    var nmW=lx-P-182-(p.hc?140:0);txt(g,p.name,P+156,y+47,32,T.fg,true,'left',nmW);
    if(p.hc){g.font=tImgF(32,true);var nw=Math.min(g.measureText(p.name).width,nmW);g.strokeStyle=T.best;g.lineWidth=2;tImgRR(g,P+166+nw,y+18,124,38,8);g.stroke();txt(g,'ハンデ −'+p.hc,P+228+nw,y+45,22,T.best,true,'center');}
    W.forEach((l,j)=>txt(g,l,P+156,y+88+j*34,24,T.sub));
  }});});
  var fi=m.rounds.findIndex(rd=>rd.name==='決勝'),src=fi>=0?tImgSrcM(m,fi):null;
  if(src&&src.heats.length){
    B.push({h:40,draw:()=>{}});
    var c=tImgCard(src,src.heats[0],IW);B.push({h:c.h+18,draw:(g,y)=>c.draw(g,P,y)});
  }
  return B;
}

// ── Making a picture: what, then to this phone or to the SD card ─────────
// o: {sd (a tournament CSV on the card, else this one), kind ('a4' | 'sns' |
// 'round' | 'heat'), ri, hi}. → {title, base, pages} or a reason.
function tImgBuild(o){
  var stamp=()=>{var d=new Date();return 'tour_'+d.getFullYear()+pad(d.getMonth()+1,2)+pad(d.getDate(),2)+'_'+pad(d.getHours(),2)+pad(d.getMinutes(),2);};
  var base0=o.sd?o.sd.replace(/\.csv$/,''):stamp(),B,title;
  if(o.kind==='a4'||o.kind==='sns'){
    var m=tImgModel(o.sd);if(!m||!m.standings||!m.standings.length)return '大会の結果がありません';
    tImgPage(o.kind==='a4'?'a4':'phone');B=o.kind==='a4'?tImgBlocks(m):tImgSnsBlocks(m);
    return {title:m.name,base:base0+(o.kind==='sns'?'_sns':''),pages:tImgPages(B)};
  }
  var src=o.sd?tImgSrcM(tImgModel(o.sd),o.ri):tour&&tImgSrcLive(o.ri);if(!src||!src.heats.length)return 'ラウンドがありません';
  if(o.kind==='heat'&&!src.heats.some(x=>x.no===o.hi+1))return 'ヒートがありません';
  tImgPage('phone');B=tImgRoundBlocks(src,o.kind==='heat'?o.hi:null);
  return {title:src.name,base:base0+'_'+src.tag+(o.kind==='heat'?'_h'+(o.hi+1):''),pages:tImgPages(B)};
}
var tourImgBusy=false,tourImgUrls=[];
// dest 'sd': onto the card (to download from the SD tab); 'local': shown
// here to keep (long-press → save to photos, or ⬇).
async function tImgSave(o,dest){
  if(tourImgBusy)return;
  if(dest==='sd'){
    if(!isAuthed){toast('🔒 SD に保存するにはログインしてください');return;}
    if(raceRunning){toast('⚠️ レース中は SD に保存できません');return;}
  }
  var b=tImgBuild(o);if(typeof b==='string'){toast('⚠️ '+b);return;}
  tourImgBusy=true;
  try{
    var saved=[];
    for(var i=0;i<b.pages.length;i++){
      var cv=tImgDraw(b.title,b.pages,i),blob=await new Promise(ok=>cv.toBlob(ok,'image/png'));
      cv.width=cv.height=1;   // let the memory go before the next page
      var name=b.base+(i?'_'+(i+1):'')+'.png';
      if(dest!=='sd'){saved.push({name:name,url:URL.createObjectURL(blob),blob:blob});continue;}
      var r=await fetch('/api/sd/upload?path='+encodeURIComponent('/'+name)+'&token='+encodeURIComponent(authToken||''),{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:blob});
      if(r.status===403){toast('🔒 ログインし直してください');return;}
      if(!r.ok){toast(r.status===503?'⚠️ SD カードがありません':r.status===413?'⚠️ 画像が大きすぎて保存できませんでした':'⚠️ 保存エラー',4000);return;}
      saved.push(name);
    }
    if(dest!=='sd'){tImgShow(saved);return;}
    tourImgClose();
    toast('🖼 SD に '+saved.join('、')+' を保存しました（SD タブの「📁 ファイル」から ⬇ DL）',5000);
    if(typeof refreshSdFiles==='function'&&sdPresent)refreshSdFiles();
  }catch(e){toast('⚠️ 画像を作れませんでした');}
  finally{tourImgBusy=false;}
}
// Kept for the old buttons' calls: this tournament (or a saved one) on A4,
// or the round now (lineup) on the card.
function tourSaveImage(sdName,lineup){
  return tImgSave({sd:sdName||null,kind:lineup?'round':'a4',ri:lineup&&tour?tour.rounds.length-1:0,hi:0},'sd');
}

// The dialog: which picture, where to.
var tourImgSel=null;
function tImgRounds(){
  if(tourImgSel.sd){var t=tourPast[tourImgSel.sd];if(!t)return [];
    return t.rounds.map((rd,i)=>({i:i,n:tImgRoundName(rd.name),hs:rd.heats.map((hh,hi)=>hh&&hh.length?hi:-1).filter(x=>x>=0)})).filter(x=>x.hs.length);}
  return tour?tour.rounds.map((r,i)=>({i:i,n:tImgRoundName(tRoundName(r)),hs:r.heats.map((h,hi)=>hi)})):[];
}
function tImgDone(){return tourImgSel.sd?!!tourPast[tourImgSel.sd]:!!(tour&&tour.stage==='done');}
function tImgCanSd(){return isAuthed&&sdPresent;}
// pre: {kind, ri, hi} to open with (the heat review's buttons).
function tourImgOpen(sdName,pre){
  if(!sdName&&!tour)return;
  var dest='local';try{dest=localStorage.getItem('tourImgDest')||'local';}catch(e){}
  tourImgSel={sd:sdName||null,kind:'round',ri:0,hi:0,dest:dest};
  var R=tImgRounds();
  if(tImgDone())tourImgSel.kind='sns';
  if(R.length)tourImgSel.ri=R[R.length-1].i;
  if(!sdName&&tour&&tour.stage!=='done'){var r=tour.rounds[tourImgSel.ri],c=tour.cur&&tour.cur.r===tourImgSel.ri?tour.cur.h:r?r.heats.findIndex(h=>!h.res):0;tourImgSel.hi=Math.max(0,c);}
  else if(R.length)tourImgSel.hi=R[R.length-1].hs[0];
  if(pre){tourImgSel.kind=pre.kind;tourImgSel.ri=pre.ri;tourImgSel.hi=pre.hi;}
  tImgForm();document.getElementById('tourImgModal').style.display='flex';
}
function tImgForm(){
  var s=tourImgSel,R=tImgRounds(),done=tImgDone(),canSd=tImgCanSd();
  if(!canSd)s.dest='local';
  var K=(done?[['sns','大会結果（スマホ・SNS 向け）'],['a4','大会結果（A4・印刷向け）']]:[]).concat([['round','ラウンドの組み合わせ・結果'],['heat','1 ヒートの組み合わせ・結果']]);
  if(!K.some(k=>k[0]===s.kind))s.kind=K[0][0];
  var rd=R.find(x=>x.i===s.ri)||R[R.length-1];if(rd){s.ri=rd.i;if(rd.hs.indexOf(s.hi)<0)s.hi=rd.hs[0];}
  var sel=(id,opts,v)=>'<select id="'+id+'" onchange="tImgRead()" style="flex:1;min-width:0;background:var(--sf2);border:1px solid var(--bd);color:var(--tx);border-radius:6px;padding:6px 8px;font-size:13px">'+opts.map(o=>'<option value="'+o[0]+'"'+(String(o[0])===String(v)?' selected':'')+'>'+o[1]+'</option>').join('')+'</select>';
  var row=(l,c)=>'<div style="display:flex;align-items:center;gap:8px;margin:6px 0"><label style="width:70px;font-size:13px;color:var(--muted)">'+l+'</label>'+c+'</div>';
  var h=row('種類',sel('tiKind',K,s.kind));
  if((s.kind==='round'||s.kind==='heat')&&R.length)h+=row('ラウンド',sel('tiRound',R.map(x=>[x.i,x.n]),s.ri));
  if(s.kind==='heat'&&rd)h+=row('ヒート',sel('tiHeat',rd.hs.map(hi=>[hi,rd.n==='決勝'?'決勝':'ヒート '+(hi+1)]),s.hi));
  var dr=(v,t,dis)=>'<label style="display:flex;align-items:center;gap:6px;font-size:13px;'+(dis?'opacity:.45':'')+'"><input type="radio" name="tiDest" value="'+v+'"'+(s.dest===v?' checked':'')+(dis?' disabled':'')+' onchange="tImgRead()">'+t+'</label>';
  h+=row('保存先','<div style="display:flex;flex-direction:column;gap:4px">'+dr('local','📱 この端末（スマホ・PC）')+dr('sd','💾 SD カード',!canSd)+'</div>');
  if(!canSd)h+='<div class="tr-step">SD カードへの保存は、管理者でログインしているときだけ（SD カードが必要）。</div>';
  h+='<div class="tr-step" style="margin-top:6px">'+({sns:'スマホの幅の縦長 1 枚に、最終順位（決め手・ライフ）と決勝の結果を大きな文字で。',a4:'A4 縦（印刷向け）に、最終順位と全ヒートの結果（ラップ付き）。収まらないときは数枚。',round:'スマホの幅で、そのラウンドの全ヒート。飛ぶ前はチャネル・ライフ・ハンデとルール、飛んだヒートは結果とラップ。',heat:'スマホの幅で、1 ヒートだけ。飛ぶ前はチャネル・ライフ・ハンデ、飛んだあとは結果とラップ。'})[s.kind]+'</div>';
  h+='<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px"><button class="btn-secondary" onclick="tourImgClose()">キャンセル</button><button class="btn-success" onclick="tImgGo()">🖼 作る</button></div>';
  document.getElementById('tiBody').innerHTML=h;
}
function tImgRead(){
  var s=tourImgSel,v=id=>{var e=document.getElementById(id);return e?e.value:null;};
  var k=v('tiKind');if(k)s.kind=k;
  var r=v('tiRound');if(r!=null&&+r!==s.ri){s.ri=+r;s.hi=-1;}
  var hh=v('tiHeat');if(hh!=null&&s.hi>=0)s.hi=+hh;
  var d=document.querySelector('input[name=tiDest]:checked');if(d){s.dest=d.value;try{localStorage.setItem('tourImgDest',s.dest);}catch(e){}}
  tImgForm();
}
async function tImgGo(){
  var b=document.querySelector('#tiBody .btn-success');if(b){b.disabled=true;b.textContent='作っています…';}
  await tImgSave(tourImgSel,tourImgSel.dest);
  if(b&&document.body.contains(b)){b.disabled=false;b.textContent='🖼 作る';}
}
// The pictures made for this phone: each to keep.
// Sending them on (LINE, AirDrop, mail ...) from here, where the browser
// shares files: only on a secure page (https), so not on the timer's own
// http address; there the picture is saved first, then sent from Photos.
var tourImgFiles=[];
function tImgShareable(){
  try{return !!(navigator.canShare&&tourImgFiles.length&&navigator.canShare({files:tourImgFiles}));}catch(e){return false;}
}
async function tImgShare(){
  try{await navigator.share({files:tourImgFiles});}
  catch(e){if(e&&e.name!=='AbortError')toast('⚠️ 送れませんでした。画像を保存してから送ってください',4000);}
}
function tImgShow(list){
  tImgFree();tourImgUrls=list.map(x=>x.url);
  tourImgFiles=[];try{tourImgFiles=list.map(x=>new File([x.blob],x.name,{type:'image/png'}));}catch(e){}
  var share=tImgShareable();
  document.getElementById('tiBody').innerHTML=(share?'<div style="display:flex;justify-content:flex-end;margin-bottom:8px"><button class="btn-success" onclick="tImgShare()">📤 送る（LINE など）</button></div>':'')
    +'<div class="tr-step" style="margin-bottom:8px">📱 iPhone：画像を長押し →「写真に保存」'+(IS_IOS?'（長押しのメニューの「共有」から LINE などへそのまま送れます）':'')+'。Android・PC：「⬇ 保存」。保存した画像は SNS や LINE でそのまま送れます。</div>'
    +list.map(x=>'<div style="margin-bottom:12px"><img src="'+x.url+'" alt="'+esc(x.name)+'" style="width:100%;display:block;border:1px solid var(--bd);border-radius:6px;background:#fff">'
      +'<div style="display:flex;align-items:center;gap:8px;margin-top:4px"><span class="res-muted" style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">'+esc(x.name)+'</span><a class="btn-secondary res-btn" href="'+x.url+'" download="'+esc(x.name)+'" style="text-decoration:none">⬇ 保存</a></div></div>').join('')
    +'<div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn-secondary" onclick="tImgForm()">← 戻る</button><button class="btn-secondary" onclick="tourImgClose()">閉じる</button></div>';
  var box=document.querySelector('#tourImgModal .modal-box');if(box)box.scrollTop=0;
}
function tImgFree(){tourImgUrls.forEach(u=>URL.revokeObjectURL(u));tourImgUrls=[];tourImgFiles=[];}
function tourImgClose(){tImgFree();var m=document.getElementById('tourImgModal');if(m)m.style.display='none';}
