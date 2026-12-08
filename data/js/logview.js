// ── Log tab: events of the timer (S3) and the C5 receiver ────────────────
var logData=null;
var LOG_KIND=['情報','異常','復帰','警告','チャネル送信'];

function logUptime(ms){
  var s=Math.floor(ms/1000),h=Math.floor(s/3600),m=Math.floor(s%3600/60);
  return (h?h+':'+String(m).padStart(2,'0'):m)+':'+String(s%60).padStart(2,'0');
}

async function loadLog(){
  try{
    var r=await fetch('/api/log');
    logData=await r.json();
  }catch(e){logData=null;}
  renderLog();
}

function renderLog(){
  var el=document.getElementById('logBody');if(!el)return;
  var note=document.getElementById('logSdNote'),btn=document.getElementById('logSdBtn');
  if(!logData){el.innerHTML='<p class="res-muted">⚠️ 読み込めませんでした</p>';return;}
  if(note)note.textContent=logData.sd
    ?'SD カードあり：イベントは '+logData.file+' にも自動で追記しています。'
    :'SD カードなし：タイマーの中に最新 '+logData.max+' 行だけ残ります（電源を切ると消えます）。';
  if(btn)btn.disabled=!logData.sd;
  var onlyFault=document.getElementById('logOnlyFault').checked;
  var src=document.getElementById('logSrc').value;
  var rows=(logData.rows||[]).filter(function(r){
    return (!onlyFault||r.kind===1||r.kind===3)&&(!src||r.src===src);
  });
  document.getElementById('logCount').textContent=' '+rows.length+' / '+(logData.rows||[]).length+' 件（最大 '+logData.max+'）';
  if(!rows.length){el.innerHTML='<p class="res-muted">イベントはありません</p>';return;}
  var h='<table class="log-table"><tr><th>日時</th><th>起動後</th><th>機器</th><th>種類</th></tr>';
  rows.forEach(function(r){
    var d=esc(r.detail||'');
    if(r.mhz){
      var ch=r.mhz.map(function(m,i){return m?'Ch'+(i+1)+' '+m:null;}).filter(Boolean).join(', ');
      d+=(d?'<br>':'')+'<span class="res-muted">'+(ch||'チャネルなし')+'　直前60秒の送信 '+r.sent+' 回</span>';
    }
    h+='<tr class="k'+r.kind+' hd"><td class="w">'+(r.t?esc(r.t):'<span class="res-muted">時刻不明</span>')+'</td>'
      +'<td class="w">'+logUptime(r.ms)+'</td><td>'+esc(r.src)+'</td><td class="w kd">'+(LOG_KIND[r.kind]||'?')+'</td></tr>'
      +(d?'<tr class="dt"><td colspan="4">'+d+'</td></tr>':'');
  });
  el.innerHTML=h+'</table>';
}

function logFileStamp(){
  var d=new Date(),p=function(n){return String(n).padStart(2,'0');};
  return d.getFullYear()+p(d.getMonth()+1)+p(d.getDate())+'_'+p(d.getHours())+p(d.getMinutes());
}

function downloadLogCsv(){
  var a=document.createElement('a');
  a.href='/api/log.csv';
  a.download='timer_log_'+logFileStamp()+'.csv';
  document.body.appendChild(a);a.click();a.remove();
}

async function saveLogToSd(){
  try{
    var r=await fetch('/api/log/sd',{method:'POST'});
    var j=await r.json();
    toast(j.ok?'✅ SD に保存しました：'+j.path:'⚠️ SD に保存できませんでした',5000);
  }catch(e){toast('⚠️ 接続エラー');}
}

async function clearLogView(){
  if(!confirm('画面のログをクリアします（SD のファイルは消えません）'))return;
  try{await fetch('/api/log/clear',{method:'POST'});}catch(e){}
  loadLog();
}
