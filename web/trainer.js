// The puzzle trainer, in the browser. The page gives it the puzzles and the progress in #data.
'use strict';
{
const $=i=>document.getElementById(i),DAY=864e5;
const INK='#161616',RED='#9E3B31',BLUE='#35546E',GRAY='#6E6E6E',calm=matchMedia('(prefers-reduced-motion:reduce)').matches;
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const esc=s=>String(s).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const DATA=JSON.parse($('data').textContent),PIECES=DATA.pieces,GAPS=DATA.gaps,PUZ=DATA.puzzles;
let rec=DATA.progress,cur=null,run=0,focusSq='e4',practice=null;

/* ---------- progress: one small record per puzzle {gap,due,seen,solved,missed} ---------- */
// A result that could not be sent waits in this browser, and goes along with the next one.
const KEY='ack-unsent:'+DATA.save;let unsent={},saving=Promise.resolve();
// A coach tries the puzzles of a player. Then DATA.save is empty, and nothing is kept or sent.
const OWN=!!DATA.save;
if(OWN)try{unsent=JSON.parse(localStorage.getItem(KEY)||'{}')||{}}catch{}
const keepLocal=()=>{try{Object.keys(unsent).length?localStorage.setItem(KEY,JSON.stringify(unsent)):localStorage.removeItem(KEY)}catch{}};
const merge=(from)=>{for(const k in from)if(!rec[k]||from[k].seen>rec[k].seen)rec[k]=from[k]};
merge(unsent);
const post=body=>!OWN?Promise.resolve():fetch(DATA.save,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),redirect:'error'}).then(r=>{if(!r.ok)throw r.status});
const send=()=>saving=saving.then(async()=>{
 const now={...unsent};if(!Object.keys(now).length)return;
 try{await post({records:Object.entries(now).slice(0,500).map(([puzzle,r])=>({puzzle,...r}))});for(const k in now)if(unsent[k]===now[k])delete unsent[k];keepLocal();$('trouble').hidden=true}
 catch{$('trouble').hidden=false}
});
const save=(id,r)=>{rec[id]={...r,seen:Date.now()};if(!OWN)return;unsent[id]=rec[id];keepLocal();send()};
const get=id=>rec[id]||{gap:0,due:0,seen:0,solved:0,missed:0};
const isDue=p=>get(p.id).due<=Date.now();
const day=n=>{const d=new Date();d.setHours(0,0,0,0);d.setDate(d.getDate()+n);return+d};
const when=t=>{const n=Math.round((t-day(0))/DAY);return t<=Date.now()?'today':n<=1?'tomorrow':n<7?`in ${n} days`:'on '+new Date(t).toLocaleDateString('en-US',{month:'long',day:'numeric'})};

/* ---------- board: the locked ACK board, drawn from pieces.json ---------- */
const flip=()=>cur?.p.side=='black';
const xy=s=>{const f=s.charCodeAt(0)-97,r=8-s[1];return flip()?[7-f,7-r]:[f,r]};
const at=(x,y)=>x<0||y<0||x>7||y>7?null:flip()?'abcdefgh'[7-x]+(y+1):'abcdefgh'[x]+(8-y);
const names={p:'pawn',n:'knight',b:'bishop',r:'rook',q:'queen',k:'king'};
const shape=c=>{const [b,d]=PIECES[c.color=='w'?c.type.toUpperCase():c.type];return `<path d="${b}" fill="#FFFFFF" stroke="#FFFFFF" stroke-width="1.5" stroke-linejoin="round"/><path d="${d}" fill="${INK}"/>`};
function arrow(m,c){ // a knight's arrow goes two squares, then turns for one
 const mid=p=>p.map(v=>v*50+25),a=mid(xy(m.slice(0,2))),b=mid(xy(m.slice(2,4))),dx=Math.abs(b[0]-a[0]),dy=Math.abs(b[1]-a[1]);
 const turn=dx==50&&dy==100?[a[0],b[1]]:dx==100&&dy==50?[b[0],a[1]]:null,go=(p,q,n)=>{const d=Math.hypot(q[0]-p[0],q[1]-p[1]);return[(q[0]-p[0])/d*n,(q[1]-p[1])/d*n]};
 const s=go(a,turn||b,20),e=go(turn||a,b,16),n=[e[0]*11/16,e[1]*11/16],h=[b[0]-e[0],b[1]-e[1]];
 const l=`points="${[[a[0]+s[0],a[1]+s[1]],...(turn?[turn]:[]),h].join(' ')}" fill="none"`;
 return `<polyline ${l} stroke="#FFFFFF" stroke-width="10"/><polyline ${l} stroke="${c}" stroke-width="6"/><polygon points="${b} ${h[0]-n[1]},${h[1]+n[0]} ${h[0]+n[1]},${h[1]-n[0]}" fill="${c}" stroke="#FFFFFF" stroke-width="2" paint-order="stroke"/>`}
function draw(){
 const g=cur.g;let h='',t='';
 for(let y=0;y<8;y++)for(let x=0;x<8;x++)h+=`<rect x="${x*50}" y="${y*50}" width="50" height="50" fill="${(x+y)%2?'#CFCFCC':'#FFFFFF'}"/>`;
 h+=`<rect x="-1.5" y="-1.5" width="403" height="403" fill="none" stroke="${INK}" stroke-width="3"/>`;
 for(let y=0;y<8;y++)for(let x=0;x<8;x++){const s=at(x,y),c=g.get(s);if(c)h+=`<g class="pc" data-s="${s}"><g transform="translate(${x*50+1.5} ${y*50+10.9}) scale(.94)">${shape(c)}</g></g>`;
  t+=`<button type="button" data-s="${s}" tabindex="${s==focusSq?0:-1}" aria-label="${s}${c?', '+(c.color=='w'?'white ':'black ')+names[c.type]:''}${s==cur.sel?', selected':''}"></button>`}
 if(cur.hint)h+=arrow(cur.hint,BLUE);else if(cur.last)h+=arrow(cur.last,GRAY);
 $('svg').innerHTML=h;
 const had=$('keys').contains(document.activeElement);$('keys').innerHTML=t;if(had)$('keys').querySelector('[tabindex="0"]').focus({preventScroll:true});
}
async function slide(u){
 const el=$('svg').querySelector(`.pc[data-s="${u.slice(0,2)}"]`);if(!el||calm)return;
 const a=xy(u.slice(0,2)),b=xy(u.slice(2,4));el.parentNode.append(el);
 await Promise.race([el.animate([{transform:'translate(0,0)'},{transform:`translate(${(b[0]-a[0])*50}px,${(b[1]-a[1])*50}px)`}],{duration:320,easing:'ease-in-out',fill:'forwards'}).finished,wait(600)]);
}
const mv=(g,u)=>g.move({from:u.slice(0,2),to:u.slice(2,4),promotion:u[4]||'q'});

/* ---------- clocks, as they stood in the real game ---------- */
let showClocks=DATA.clocks;
const time=s=>{const n=Math.floor(s);return Math.floor(n/60)+':'+String(n%60).padStart(2,'0')};
const took=s=>{const n=Math.round(s);return n<1?'at once':`after ${n>=60?`${Math.floor(n/60)} min${n%60?` ${n%60} s`:''}`:n==1?'1 second':n+' seconds'}`};
function clocks(){
 const c=cur?.p.clock,on=!!c&&showClocks;$('clocks').checked=showClocks;$('c-opp').hidden=$('you').hidden=!on;$('c-you').hidden=!c;
 if(on)for(const[b,v]of[[$('c-opp').querySelector('b'),c.opponent],[$('you').querySelector('b'),c.you]]){b.textContent=time(v);b.className=v<60?'low':''}
}
$('clocks').onchange=()=>{showClocks=$('clocks').checked;post({clocks:showClocks}).catch(()=>{$('trouble').hidden=false});clocks()};

/* ---------- one puzzle ---------- */
const say=(kind,bold,text,...rest)=>{$('msg').innerHTML=`<p class="say ${kind}"><b>${esc(bold)}</b> ${esc(text)}</p>`+rest.filter(Boolean).join('')};
const btn=(next,show,again)=>{$('next').hidden=!next;$('show').hidden=!show;$('hint').hidden=!show||cur.i>0||!ideaOf(cur.p);$('again').hidden=!again};
const ideaOf=p=>p.why&&DATA.ideas[p.idea]?{...DATA.ideas[p.idea],why:p.why}:null;
const side=p=>p.side=='black'?'Black':'White';
async function opening(){
 const me=run,p=cur.p;cur.busy=true;cur.sel=cur.hint=null;
 cur.g=new Chess(p.before||p.fen);cur.last=null;draw();
 if(p.before){
  $('head').textContent='Watch your opponent\u2019s move';
  await wait(700);if(me!=run)return;
  const m=new Chess(p.before).move(p.last,{sloppy:true}),u=m.from+m.to+(m.promotion||'');
  await slide(u);if(me!=run)return;
  mv(cur.g,u);cur.last=u;$('sub').textContent=`They just played ${m.san}.`;
 }
 $('head').textContent=side(p)+' to move';cur.busy=false;draw();btn(false,true,!!p.before);
}
function start(p){
 run++;cur={p,i:0,missed:false,hinted:false,wrong:0,g:null,sel:null,busy:true};
 $('promo').hidden=true;$('sub').textContent='';btn(false,false,false);
 const r=get(p.id);
 say('',r.solved||r.missed?(isDue(p)?'You have seen this one.':'Practice.'):'New puzzle.','Find the best move.');
 about(p);left();clocks();if($('turn').getBoundingClientRect().top<0)$('turn').scrollIntoView({block:'start'});
 return opening();
}
function miss(){
 if(cur.missed)return;cur.missed=true;
 const r=get(cur.p.id);save(cur.p.id,{...r,gap:0,due:Date.now(),missed:r.missed+1});left();
}
function finish(san){
 const p=cur.p,r=get(p.id),due=isDue(p);cur.done=true;cur.busy=true;
 const idea=ideaOf(p);let back;
 if(cur.missed)back='You will see this one again before you finish today.';
 else if(due){const gap=cur.hinted?1:Math.min(7,r.gap+1);save(p.id,{...r,gap,due:day(GAPS[gap]),solved:r.solved+1});back=`It comes back ${when(get(p.id).due)}.`}
 else back=`That was practice. It still comes back ${when(r.due)}.`;
 if(!OWN)back='';
 const g=new Chess(p.fen),key=mv(g,p.line[0]).san;
 const why=p.mate_in?`${key} forces checkmate in\u00a0${p.mate_in}.`:`After ${key}, ${side(p)} is ${p.score<1.5?'a little better':`ahead by about ${Math.round(p.score)} pawns`}.`;
 say('good',cur.missed?'That\u2019s the move.':'Right.',why,
  idea?`<div class="idea"><h3>${esc(idea.name)}</h3><p>${esc(idea.why)}</p><p><b>Ask yourself:</b> ${esc(idea.ask)}</p></div>`:'',
  p.picked?`<p><b>${esc(p.picked.by)} picked this puzzle.</b> ${esc(p.picked.why||'')}</p>`:'',
  `<p>In the game ${OWN?'you':esc(DATA.name)} played ${esc(p.played)}${p.clock&&showClocks?' '+took(p.clock.spent):''}. ${/^https:\/\//.test(p.url)?`<a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">Open the game</a>`:''}${p.analyses.length?` <a href="${esc(DATA.analysis+p.analyses.at(-1))}">Read analysis No. ${p.analyses.at(-1)}</a>`:''}</p>`,
  p.rest&&!cur.g.in_checkmate()?`<p class="small">How it ends: ${esc(p.rest)}</p>`:'',
p.letters?.length?`<p class="small">On your checklist: ${esc(p.letters.map(l=>DATA.questions[l]?`${l}, ${DATA.questions[l]}`:l).join('; '))}.</p>`:'',back&&`<p><b>${esc(back)}</b></p>`);
 $('head').textContent='Solved';$('sub').textContent='';left();
 const more=practice?practice.length:SCOPE.some(isDue);$('next').textContent=more?'Next puzzle':'Finish';btn(true,false,false);
}
async function tryMove(u,dragged){
 const me=run,p=cur.p,want=p.line[cur.i];
 cur.sel=null;
 const test=new Chess(cur.g.fen()),m=mv(test,u);if(!m){draw();return}
 const full=m.from+m.to+(m.promotion||'');
 cur.busy=true;
 if(!dragged){draw();await slide(full);if(me!=run)return}
 if(full==want||test.in_checkmate()){
  mv(cur.g,full);cur.last=null;cur.hint=null;draw();
  if(full!=want||cur.i+1>=p.line.length){cur.i=p.line.length;return finish(m.san)}
  say('good','Right.',`${m.san}. Now the reply.`);btn(false,false,false);
  await wait(650);if(me!=run)return;
  const reply=p.line[cur.i+1];await slide(reply);if(me!=run)return;
  const r=mv(cur.g,reply);cur.last=reply;cur.i+=2;cur.wrong=0;cur.busy=false;draw();
  $('sub').textContent=`They replied ${r.san}.`;
  say('good','Right.','Keep going. Find the next move.');btn(false,true,false);return;
 }
 // not the move: show it on the board for a moment, then take it back
 const keep=cur.g,was=cur.last;cur.g=test;cur.last=null;draw();
 if(cur.i==0&&m.san.replace(/[+#]/,'')==String(p.also_wins||'').replace(/[+#]/,''))p.mate_in?say('good',m.san+' is good too.','But there is a faster way to win. Find it.'):say('good',m.san+' is good too.','But there is an even better move. Find it.');
 else{
  miss();cur.wrong++;
  if(cur.i==0&&m.san.replace(/[+#]/,'')==String(p.played).replace(/^\d+\.+\s*/,'').replace(/[+#]/,''))say('bad','Not '+m.san+'.','That is what you played in the game. There is a better move.');
  else say('bad','Not '+m.san+'.',cur.wrong>1?'Try again, or press Show the move.':'Try again.');
 }
 await wait(700);if(me!=run)return;
 cur.g=keep;cur.last=was;cur.busy=false;draw();
}
function pick(u,dragged){ // ask which piece when a pawn reaches the end
 const ms=cur.g.moves({square:u.slice(0,2),verbose:true}).filter(m=>m.to==u.slice(2));
 if(!ms.length)return false;
 if(!ms[0].promotion){tryMove(u,dragged);return true}
 cur.sel=null;cur.busy=true;draw();
 const box=$('promo'),col=cur.g.turn();box.hidden=false;
 box.innerHTML='<span>Turn the pawn into</span>'+[...'qrbn'].map(t=>`<button type="button" data-t="${t}" aria-label="${names[t]}"><svg viewBox="0 -8 50 50" width="48" height="48" aria-hidden="true">${shape({type:t,color:col})}</svg></button>`).join('');
 box.querySelectorAll('button').forEach(b=>b.onclick=()=>{box.hidden=true;cur.busy=false;tryMove(u+b.dataset.t)});
 box.querySelector('button').focus({preventScroll:true});return true;
}
const mine=s=>{const c=cur.g.get(s);return c&&c.color==cur.g.turn()};
function tap(s){
 if(!cur||cur.busy)return;
 if(cur.sel==s)cur.sel=null;else if(cur.sel&&pick(cur.sel+s))return;else cur.sel=mine(s)?s:null;
 draw();
}

/* ---------- touch, mouse and keyboard ---------- */
let drag=null;const B=$('board');
const pos=e=>{const r=$('svg').getBoundingClientRect(),k=406/r.width;return[(e.clientX-r.left)*k-3,(e.clientY-r.top)*k-3]};
const sqAt=([x,y])=>at(Math.floor(x/50),Math.floor(y/50));
B.addEventListener('pointerdown',e=>{
 if(!cur||cur.busy||!e.isPrimary||e.button||e.target.closest('#promo'))return;
 const a=pos(e),s=sqAt(a);if(!s)return;e.preventDefault();B.setPointerCapture(e.pointerId);
 const was=cur.sel;
 if(mine(s)){drag={s,a,was,on:false};cur.sel=s;draw()}else{drag=null;tap(s)}
});
B.addEventListener('pointermove',e=>{
 if(!drag)return;const b=pos(e),dx=b[0]-drag.a[0],dy=b[1]-drag.a[1];
 if(!drag.on&&Math.hypot(dx,dy)<8)return;
 const el=$('svg').querySelector(`.pc[data-s="${drag.s}"]`);if(!el)return;
 if(!drag.on){drag.on=true;el.parentNode.append(el)}
 const[x,y]=xy(drag.s);el.setAttribute('transform',`translate(${b[0]-x*50-25} ${b[1]-y*50-25})`);
});
B.addEventListener('pointerup',e=>{
 if(!drag)return;const d=drag;drag=null;if(cur.busy)return;
 if(!d.on){if(d.was==d.s){cur.sel=null;draw()}return}
 const s=sqAt(pos(e));if(!s||s==d.s||!pick(d.s+s,true))draw();
});
B.addEventListener('pointercancel',()=>{if(drag){drag=null;cur.sel=null;draw()}});
$('keys').addEventListener('click',e=>{if(e.target.dataset.s){focusSq=e.target.dataset.s;tap(focusSq)}});
$('keys').addEventListener('keydown',e=>{
 const d={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key],s=e.target.dataset.s;if(!d||!s)return;
 const[x,y]=xy(s),n=at(x+d[0],y+d[1]);e.preventDefault();if(!n)return;
 focusSq=n;for(const b of $('keys').children)b.tabIndex=b.dataset.s==n?0:-1;$('keys').querySelector('[tabindex="0"]').focus();
});

/* ---------- what comes next ---------- */
// The page can be opened for some of the puzzles only, such as those of one analysis.
const SCOPE=DATA.scope?PUZ.filter(p=>DATA.scope.includes(p.id)):PUZ;
const about=p=>{$('about').textContent=`Puzzle ${p.n}`+(p.opponent?`, from ${OWN?'your':DATA.name+'\u2019s'} game against ${p.opponent}`:'')};
function left(){const all=PUZ.filter(isDue).length,mark=OWN&&document.querySelector('nav .due');if(mark){mark.textContent=all;mark.hidden=!all}
 const n=practice?practice.length:SCOPE.filter(isDue).length;$('left').textContent=practice?(n?`${n} more to practice`:'Last one'):OWN?n?`${n} to solve today`:'None left today':`${n} left to try`}
function next(){
 if(practice){const p=practice.shift();if(p)return start(p);practice=null}
 const due=SCOPE.filter(isDue).sort((a,b)=>get(a.id).seen-get(b.id).seen),p=due.find(p=>p!=cur?.p)||due[0];
 if(p)return start(p);
 run++;const others=SCOPE==PUZ?0:PUZ.filter(isDue).length,n=Math.min(...SCOPE.map(p=>get(p.id).due));
 $('head').textContent=OWN?'Done for today':'That was the last one';$('sub').textContent=$('about').textContent='';
 say('good','Nothing left to solve'+(SCOPE==PUZ?'.':' here.'),OWN?`The next one comes back ${when(n)}.`:'',
  `<div class="row">${others?`<a class="btn dark" href="${esc(DATA.solve)}">Solve ${others} other ${others==1?'puzzle':'puzzles'}</a>`:''}<button type="button" id="practice">Practice ${SCOPE==PUZ?'all':'these'} again</button><a class="btn" href="${esc(DATA.all)}">See all puzzles</a></div>`,
  OWN&&'<p class="small">Practice never makes a gap longer. A miss in practice does bring the puzzle back.</p>');
 $('practice').onclick=()=>{practice=[...SCOPE];cur=null;next()};
 if(cur){cur.busy=true;cur.done=true;cur.sel=null}else{cur={p:SCOPE[0],g:new Chess(SCOPE[0].fen),busy:true,done:true};draw()}
 clocks();btn(false,false,false);left();
}
$('next').onclick=()=>next();
$('hint').onclick=()=>{if(!cur||cur.busy)return;cur.hinted=true;$('hint').hidden=true;say('','Ask yourself:',ideaOf(cur.p).ask)};
$('show').onclick=()=>{if(!cur||cur.busy)return;miss();cur.sel=null;cur.hint=cur.p.line[cur.i];draw();say('bad','Here it is.','Play the move on the board to go on.');$('show').hidden=$('hint').hidden=true};
$('again').onclick=()=>{if(cur&&!cur.busy&&cur.i==0){run++;const h=cur.hint;opening().then(()=>{if(h&&cur.i==0&&!cur.busy){cur.hint=h;draw();$('show').hidden=$('hint').hidden=true}})}};
// Coming back to the page, perhaps a day later: another device may have solved some.
document.addEventListener('visibilitychange',()=>{if(document.hidden||!OWN)return;send();
 fetch(DATA.save,{redirect:'error'}).then(r=>r.ok?r.json():null).then(d=>{if(!d)return;merge(d.progress);if(cur?.done&&$('next').hidden&&!practice&&SCOPE.some(isDue))next();else left()}).catch(()=>{})});

send();
const first=PUZ.find(p=>p.id==DATA.start);first?start(first):next();
}
