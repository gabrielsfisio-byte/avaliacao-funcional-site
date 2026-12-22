(function(){

const supabase = window.supabase.createClient(window.APP_CONFIG.SUPABASE_URL, window.APP_CONFIG.SUPABASE_ANON_KEY);

/* Registro de instrumentos e versões. Nenhuma conversão automática para CIF. */
const INSTRUMENT_META = {};

function metaOf(k){return INSTRUMENT_META[k]||{status:'UNAVAILABLE',administrationBlocked:true,version:'unknown',note:'Instrumento não cadastrado.'};}
const STATUS_MESSAGES=Object.freeze({VALID_OFFICIAL:'Resultado calculado conforme a versão identificada.',INCOMPLETE:'Aplicação incompleta — sem score.',LICENSE_REQUIRED:'Incorporação depende de autorização do titular.',UNAVAILABLE:'Aplicação indisponível: consulte a justificativa específica.',LEGACY_INVALID:'Aplicação histórica incompatível — dados preservados, sem recálculo.',INVALID_INPUT:'Respostas inválidas — sem score.'});
const SCORING_VERSION='4.0.0-versioned-clinimetry';
const BLOCKED_MESSAGE='Instrumento indisponível para esta aplicação. Consulte a justificativa no painel profissional.';
function statusLabel(s){return ({VALID_OFFICIAL:'Concluído',INCOMPLETE:'Incompleto',LICENSE_REQUIRED:'Autorização necessária',UNAVAILABLE:'Indisponível',LEGACY_INVALID:'Histórico incompatível',INVALID_INPUT:'Dados inválidos'})[s]||'Histórico incompatível';}
function administrationLabel(k){return metaOf(k).note;}
function canAdministerInstrument(k){return !!CURRENT_VALIDATED_INSTRUMENTS[k]&&metaOf(k).status==='VALID_OFFICIAL'&&!metaOf(k).administrationBlocked;}
const ASSIGNMENT_ALIASES=Object.freeze({fabqpa:'fabq',sss:'wpi'});
function activeKeys(keys){return [...new Set((keys||QORDER).map(k=>ASSIGNMENT_ALIASES[k]||k))].filter(canAdministerInstrument);}
function isAnswered(v){return v!==null&&v!==undefined&&v!=='NA';}
function countValidAnswers(a){return Array.isArray(a)?a.filter(isAnswered).length:0;}
function itemComplete(q,i,v){
 if(!isAnswered(v))return false;
 if(q.isItemComplete)return q.isItemComplete(i,v);
 if(q.type==='psfs')return !v.skipped&&!!v.activity.trim()&&Number.isInteger(v.score);
 return Number.isInteger(v);
}
function answerErrors(k,a){
 const q=CURRENT_VALIDATED_INSTRUMENTS[k],errors=[];
 if(!q)return ['Instrumento sem formulário atual habilitado'];
 const len=q.type==='sections'?q.data.length:q.items.length;
 if(!Array.isArray(a)||a.length!==len)return ['Comprimento inválido: esperado '+len];
 const integer=(v,max)=>Number.isInteger(v)&&v>=0&&v<=max;
 for(let i=0;i<len;i++){
  const v=a[i];let ok=false;
  if(v===null)ok=q.answerPolicy.allowNull;
  else if(v==='NA')ok=q.answerPolicy.allowNA;
  else if(q.validateItem)ok=q.validateItem(i,v);
  else if(q.type==='sections')ok=integer(v,q.data[i][1].length-1);
  else if(q.type==='likert')ok=integer(v,(q.optsPerItem?q.optsPerItem[i]:q.opts).length-1);
  else if(q.type==='yesno')ok=integer(v,1);
  else if(q.type==='sliders')ok=integer(v,10);
  else if(q.type==='psfs')ok=!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')==='activity,score,skipped'&&typeof v.activity==='string'&&v.activity.length<=1000&&typeof v.skipped==='boolean'&&(v.score===null||integer(v.score,10));
  if(!ok)errors.push('Item '+(i+1)+': resposta inválida');
 }
 return errors;
}
function validateAnswers(k,a){return !answerErrors(k,a).length;}
function cloneAnswers(a){return a===undefined?null:JSON.parse(JSON.stringify(a));}
function validateAndScore(k,a){
 const meta=metaOf(k),q=CURRENT_VALIDATED_INSTRUMENTS[k];
 const result={status:meta.status,n:0,instrumentVersion:meta.version,scoringVersion:SCORING_VERSION,answeredAt:new Date().toISOString(),rawAnswers:cloneAnswers(a)};
 if(!canAdministerInstrument(k))return result;
 const errors=answerErrors(k,a);
 if(errors.length)return {...result,status:'INVALID_INPUT'};
 result.n=a.filter((v,i)=>itemComplete(q,i,v)).length;
 if(result.n<meta.minAnswered||(q.complete&&!q.complete(a)))return {...result,status:'INCOMPLETE'};
 return {...q.score(cloneAnswers(a)),...result,status:'VALID_OFFICIAL'};
}
// Comparação independente da ordem dos campos: o Supabase (jsonb) reordena as chaves ao gravar.
function canonicalJSON(v){
 if(Array.isArray(v)) return '['+v.map(canonicalJSON).join(',')+']';
 if(v&&typeof v==='object') return '{'+Object.keys(v).filter(k=>v[k]!==undefined).sort().map(k=>JSON.stringify(k)+':'+canonicalJSON(v[k])).join(',')+'}';
 if(typeof v==='number'&&Number.isFinite(v)) return String(Math.round(v*1e9)/1e9);
 return JSON.stringify(v===undefined?null:v);
}
function effectiveStatus(k,r){
 if(!r||r.instrumentVersion!==metaOf(k).version||r.scoringVersion!==SCORING_VERSION)return 'LEGACY_INVALID';
 if(!canAdministerInstrument(k))return metaOf(k).status;
 if(!['VALID_OFFICIAL','INCOMPLETE','INVALID_INPUT'].includes(r.status))return 'INVALID_INPUT';
 const checked=validateAndScore(k,r.rawAnswers);
 if(checked.status!==r.status)return checked.status==='VALID_OFFICIAL'?'INVALID_INPUT':checked.status;
 // A changed score cannot be presented as official; historical versions are never rescored.
 if(r.status==='VALID_OFFICIAL'&&(canonicalJSON(r.metrics)!==canonicalJSON(checked.metrics)||canonicalJSON(r.calculation)!==canonicalJSON(checked.calculation)))return 'INVALID_INPUT';
 return r.status;
}
function escapeHtml(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function numberText(n){return Number(n).toLocaleString('pt-BR',{maximumFractionDigits:2});}
function scoreLines(k,r){
 if(effectiveStatus(k,r)!=='VALID_OFFICIAL')return [STATUS_MESSAGES[effectiveStatus(k,r)]];
 const lines=(r.metrics||[]).map(m=>m.name+': '+numberText(m.value)+'/'+m.max+' — '+m.direction+(m.answered!==undefined?' (respondidos: '+m.answered+'/'+m.items+')':''));
 // Interpretive text also comes from the identified algorithm, never from an arbitrary database string.
 const checked=validateAndScore(k,r.rawAnswers);
 if(checked.interpretation)lines.push(checked.interpretation);
 return lines.length?lines:['Resultado registrado por região; sem score global.'];
}
function responseLines(k,r){
 const status=effectiveStatus(k,r),q=CURRENT_VALIDATED_INSTRUMENTS[k],meta=metaOf(k);
 const lines=[STATUS_MESSAGES[status],'Data: '+(r.answeredAt||r.completedAt||'não registrada'),'Versão coletada: '+(r.instrumentVersion||'não registrada')];
 if(status==='LEGACY_INVALID'||status==='INVALID_INPUT'||!q){lines.push('Respostas originais: '+JSON.stringify(r.rawAnswers??r.answers??r.activities??null));return lines;}
 lines.push(...scoreLines(k,r),'Método: '+SCORING_VERSION,'Fonte: '+meta.source,'Validação brasileira: '+meta.brazilSource,'Regra de ausência: '+meta.missing);
 if(meta.note)lines.push('Escopo: '+meta.note);
 const vistas=helpItems(r);
 if(vistas&&vistas.length)lines.push('Explicações na tela: '+(vistas.length===r.rawAnswers.length?'todas as perguntas':(vistas.length>1?'perguntas ':'pergunta ')+juntaE(vistas))+(/^\d\d\/\d\d\/\d{4}$/.test(r.help.version)?' (textos de '+r.help.version+')':''));
 if(status==='VALID_OFFICIAL')lines.push('Memória de cálculo: '+JSON.stringify(r.calculation));
 r.rawAnswers.forEach((v,i)=>{
  const label=q.type==='sections'?q.data[i][0]:q.items[i];
  if(!isAnswered(v)){lines.push(label+': não respondido');return;}
  if(q.type==='psfs'){lines.push(label+': '+v.activity+' — '+(v.score??'não respondido')+'/10');return;}
  if(q.type==='nmq'){lines.push(label+': '+Object.entries(NMQ_FIELDS).map(([f,t])=>t+' '+(v[f]===null?'não respondido':v[f]===1?'Sim':'Não')).join(' · '));return;}
  if(q.special?.[i]==='diseases'){v.entries.forEach((n,j)=>lines.push(WAI_DISEASES[j]+': '+(['Não possuo','Minha opinião','Diagnóstico médico','Minha opinião e diagnóstico médico'][n]||'Não respondido')+(v.details[j]?' — '+v.details[j]:'')));return;}
  if(q.special?.[i]==='multi'){lines.push(label+': '+v.map(n=>q.data[i][1][n]).join('; '));return;}
  const answer=q.type==='sections'?q.data[i][1][v]:q.type==='likert'?(q.optsPerItem?q.optsPerItem[i]:q.opts)[v]:q.type==='yesno'?(v?'Sim':'Não'):v+'/10';
  lines.push(label+': '+answer);
 });
 return lines;
}
function renderItemDetail(k,r){return responseLines(k,r).map(t=>'<div class="linha">'+escapeHtml(t)+'</div>').join('');}
/* ===== IFBr-A — Índice de Funcionalidade Brasileiro (Portaria Interministerial AGU/MPS/MF/SEDH/MP nº 1/2014) =====
   Preenchido pelo profissional, não pelo paciente. Guardado na coluna própria "ifbr" (o paciente não tem acesso). */
const IFBR_DOMAINS=[
 {name:'Sensorial',acts:['Observar','Ouvir']},
 {name:'Comunicação',acts:['Comunicar-se/Recepção de mensagens','Comunicar-se/Produção de mensagens','Conversar','Discutir','Utilização de dispositivos de comunicação à distância']},
 {name:'Mobilidade',acts:['Mudar e manter a posição do corpo','Alcançar, transportar e mover objetos','Movimentos finos da mão','Deslocar-se dentro de casa','Deslocar-se dentro de edifícios que não a própria casa','Deslocar-se fora de sua casa e de outros edifícios','Utilizar transporte coletivo','Utilizar transporte individual como passageiro']},
 {name:'Cuidados Pessoais',acts:['Lavar-se','Cuidar de partes do corpo','Regulação da micção','Regulação da defecação','Vestir-se','Comer','Beber','Capacidade de identificar agravos à saúde']},
 {name:'Vida Doméstica',acts:['Preparar refeições tipo lanches','Cozinhar','Realizar tarefas domésticas','Manutenção e uso apropriado de objetos pessoais e utensílios da casa','Cuidar dos outros']},
 {name:'Educação, Trabalho e Vida Econômica',acts:['Educação','Qualificação profissional','Trabalho remunerado','Fazer compras e contratar serviços','Administração de recursos econômicos pessoais']},
 {name:'Socialização e Vida Comunitária',acts:['Regular o comportamento nas interações','Interagir de acordo com as regras sociais','Relacionamentos com estranhos','Relacionamentos familiares e com pessoas familiares','Relacionamentos íntimos','Socialização','Fazer as próprias escolhas','Vida Política e Cidadania']}];
const IFBR_ACTS=[]; IFBR_DOMAINS.forEach((d,di)=>d.acts.forEach((a,ai)=>IFBR_ACTS.push({d:di+1,code:(di+1)+'.'+(ai+1),name:a})));
const IFBR_BARRIERS=[['PT','Produtos e Tecnologia'],['AMB','Ambiente'],['AR','Apoio e Relacionamentos'],['AT','Atitudes'],['SSP','Serviços, Sistemas e Políticas']];
const IFBR_TYPES=[['auditiva','Auditiva'],['intelectual','Intelectual/Cognitiva'],['motora','Física/Motora'],['visual','Visual'],['mental','Mental']];
const IFBR_GROUPS=[
 {key:'auditiva',label:'Auditiva',types:['auditiva'],domains:[2,7],emb:'A surdez ocorreu antes dos 6 anos'},
 {key:'intelectual',label:'Intelectual-Cognitiva e Mental',types:['intelectual','mental'],domains:[5,7],emb:'Não pode ficar sozinho em segurança'},
 {key:'motora',label:'Motora',types:['motora'],domains:[3,4],emb:'Desloca-se exclusivamente em cadeira de rodas'},
 {key:'visual',label:'Visual',types:['visual'],domains:[3,5],emb:'A pessoa já não enxergava ao nascer'}];
const IFBR_SCALE=[[25,'Não realiza a atividade ou é totalmente dependente de terceiros para realizá-la. Não participa de nenhuma etapa da atividade. Se é necessário o auxílio de duas ou mais pessoas o escore deve ser 25.'],[50,'Realiza a atividade com o auxílio de terceiros. O indivíduo participa de alguma etapa da atividade. Inclui preparo e supervisão.'],[75,'Realiza a atividade de forma adaptada, sendo necessário algum tipo de modificação, ou realiza a atividade de forma diferente da habitual ou mais lentamente. Com as adaptações e modificações não depende de terceiros: tem uma independência modificada.'],[100,'Realiza a atividade de forma independente, sem nenhum tipo de adaptação ou modificação, na velocidade habitual e em segurança.']];
function ifbrEmpty(){ return {date:new Date().toISOString().slice(0,10),informant:'',types:{},emb:{},semAuxilio:{},own:Array(41).fill(null),ss:Array(41).fill(null),mp:Array(41).fill(null),barriers:Array.from({length:41},()=>[]),notes:''}; }
function ifbrClassify(t){ return t<=5739?'Deficiência grave (≤ 5.739)':t<=6354?'Deficiência moderada (5.740–6.354)':t<=7584?'Deficiência leve (6.355–7.584)':'Pontuação insuficiente para concessão (≥ 7.585)'; }
function ifbrApply(scores, draft){
 const s=(scores||[]).slice();
 if(s.length!==41||s.some(v=>![25,50,75,100].includes(v))) return {complete:false,filled:s.filter(v=>[25,50,75,100].includes(v)).length};
 const idx=d=>IFBR_ACTS.map((a,i)=>a.d===d?i:-1).filter(i=>i>=0);
 const adj=s.slice(), applied=[];
 IFBR_GROUPS.forEach(g=>{
  if(!g.types.some(t=>draft.types&&draft.types[t])) return;
  const cond=g.domains.some(d=>idx(d).some(i=>s[i]===25||s[i]===50))||g.domains.some(d=>idx(d).every(i=>s[i]===75));
  if(cond&&draft.emb&&draft.emb[g.key]){ g.domains.forEach(d=>{const m=Math.min(...idx(d).map(i=>s[i])); idx(d).forEach(i=>{adj[i]=Math.min(adj[i],m);});}); applied.push(g.label); }
 });
 return {complete:true,raw:s.reduce((a,b)=>a+b,0),total:adj.reduce((a,b)=>a+b,0),adjusted:adj,applied};
}
function ifbrSummary(draft){
 const own=ifbrApply(draft.own,draft), ss=ifbrApply(draft.ss,draft), mp=ifbrApply(draft.mp,draft);
 const out={own,ss,mp,divergences:[]};
 if(own.complete){ out.projection=own.total*2; out.projectionClass=ifbrClassify(out.projection); }
 if(ss.complete&&mp.complete){ out.inss=ss.total+mp.total; out.inssClass=ifbrClassify(out.inss); }
 IFBR_ACTS.forEach((a,i)=>{ const o=draft.own[i]; if(o==null) return; const d=[]; if(draft.ss[i]!=null&&draft.ss[i]!==o) d.push('Serviço Social: '+draft.ss[i]); if(draft.mp[i]!=null&&draft.mp[i]!==o) d.push('Médico perito: '+draft.mp[i]); if(d.length) out.divergences.push(a.code+' '+a.name+' — sua pontuação: '+o+' · '+d.join(' · ')); });
 return out;
}
function ifbrLines(p){
 const f=p&&p.ifbr; if(!f) return [];
 const s=ifbrSummary(f); const L=['='.repeat(60),'IFBr-A — AVALIAÇÃO DO ASSISTENTE TÉCNICO (Portaria Interministerial nº 1/2014)','Data da avaliação: '+(f.date||'-')+(f.informant?' · Informações prestadas por: '+f.informant:''),'='.repeat(60)];
 const tipos=IFBR_TYPES.filter(([k])=>f.types&&f.types[k]).map(([,l])=>l); L.push('Tipo de deficiência considerado: '+(tipos.join(', ')||'não informado'));
 if(s.own.complete){ L.push('Sua pontuação (1 avaliador, 41 atividades): '+s.own.total+' de 4.100'+(s.own.applied.length?' (após modelo Fuzzy: '+s.own.applied.join(', ')+'; antes do Fuzzy: '+s.own.raw+')':'')); L.push('Projeção na escala oficial (sua pontuação × 2, como se os dois avaliadores do INSS pontuassem igual): '+s.projection+' — '+s.projectionClass+'. A classificação oficial soma dois avaliadores (médico perito e serviço social); esta projeção não a substitui.'); }
 else L.push('Sua pontuação: incompleta ('+s.own.filled+'/41 atividades pontuadas).');
 if(s.inss!=null) L.push('Pontuação do INSS registrada (serviço social + médico perito, com Fuzzy): '+s.inss+' — '+s.inssClass+'.');
 if(s.divergences.length){ L.push('','Divergências entre a sua avaliação e a do INSS:'); s.divergences.forEach(d=>L.push('- '+d)); }
 L.push('','Pontuação por atividade (sua / INSS serviço social / INSS médico perito / barreiras):');
 IFBR_ACTS.forEach((a,i)=>{ const b=(f.barriers&&f.barriers[i]||[]).map(c=>(IFBR_BARRIERS.find(x=>x[0]===c)||[c,c])[1]); L.push(a.code+' '+a.name+': '+(f.own[i]??'-')+' / '+(f.ss[i]??'-')+' / '+(f.mp[i]??'-')+(b.length?' / barreiras: '+b.join(', '):'')); });
 if(f.notes) L.push('','Observações: '+f.notes);
 L.push('','Fonte: Portaria Interministerial AGU/MPS/MF/SEDH/MP nº 1, de 27/01/2014 (DOU 30/01/2014), aplicada pela jurisprudência como vigente (ex.: TRF4, 2024). As descrições e exemplos detalhados de cada atividade constantes do anexo oficial devem ser consultados na Portaria.','');
 return L;
}
function ifbrCardHtml(p){
 const f=p.ifbr; let res='Ainda não preenchido.';
 if(f){ const s=ifbrSummary(f); res = s.own.complete ? `Sua pontuação: <strong>${s.own.total}</strong>/4.100 · projeção: <strong>${s.projection}</strong> — ${escapeHtml(s.projectionClass)}${s.inss!=null?`<br>INSS registrado: <strong>${s.inss}</strong> — ${escapeHtml(s.inssClass)} · ${s.divergences.length} divergência(s)`:''}` : `Em andamento: ${s.own.filled}/41 atividades pontuadas.`; }
 return `<div class="score-line"><div class="sname">IFBr-A — sua avaliação de funcionalidade</div><div class="sdetail">${res}</div><button type="button" class="btn btn-ghost largo" data-ifbr-open="${p.id}">${ico('ficha')}${f?'Abrir / editar IFBr-A':'Preencher IFBr-A'}</button></div>`;
}

/* ===== PONTOS PARA ESCLARECER — checagem de coerência entre respostas (uso exclusivo do profissional) =====
   Inconsistência NÃO é prova de exagero ou simulação: estes questionários não foram validados para isso.
   Cada ponto é um convite a esclarecer com o paciente; nunca uma conclusão sobre credibilidade. */
function consistencyFlags(p){
 const R=(p&&p.responses)||{}, flags=[];
 const get=k=>{ const r=R[k]; return (r&&Array.isArray(r.rawAnswers)&&effectiveStatus(k,r)==='VALID_OFFICIAL')?r.rawAnswers:null; };
 const optText=(k,i,v)=>{ const q=QUESTIONNAIRES[k]; if(!q) return String(v); if(q.type==='yesno') return v===1?'Sim':'Não'; if(q.type==='sliders') return v+'/10'; const o=q.type==='sections'?q.data[i][1]:(q.optsPerItem?q.optsPerItem[i]:q.opts); return (o&&o[v]!==undefined)?String(o[v]).replace(/^\d+ — /,''):String(v); };
 const itemText=(k,i)=>{ const q=QUESTIONNAIRES[k]; const it=q.type==='sections'?q.data[i][0]:q.items[i]; return String(it).replace(/^Nos últimos (30|7) (dias|DIAS)[^:]*:\s*/,''); };
 const name=k=>{ const t=(QUESTIONNAIRES[k]||{}).title||k; return t.split(' — ')[0]; };
 const say=(k,i)=>`${name(k)}, "${itemText(k,i)}": ${optText(k,i,get(k)[i])}`;
 const add=(nivel,titulo,a,b,pergunta)=>flags.push({nivel,titulo,detalhe:[a,b].filter(Boolean),pergunta});
 // fontes "sem dificuldade" (none) e "dificuldade máxima / incapaz" (max) por tema
 const src=(k,i,noneVal,maxVal)=>{ const a=get(k); if(!a||!Number.isInteger(a[i])) return null; return {k,i,state:a[i]===noneVal?'none':a[i]===maxVal?'max':'mid'}; };
 function cross(tema,list,pergunta){
  const s=list.filter(Boolean), none=s.filter(x=>x.state==='none'), max=s.filter(x=>x.state==='max');
  if(none.length&&max.length) add('Contradição',tema+': uma resposta indica nenhuma dificuldade e outra indica incapacidade',say(none[0].k,none[0].i),say(max[0].k,max[0].i),pergunta);
 }
 // 1) Escala Numérica de Dor (END)
 const e=get('eva');
 if(e){
  if(e[0]>e[1]) add('Contradição','Dor em repouso maior que a dor no pior momento do dia',say('eva',0),say('eva',1),'"Você marcou mais dor agora, parado, do que no pior momento do seu dia. Me explica como a dor varia ao longo do dia?"');
  if(e[2]>e[1]) add('Contradição','Dor no melhor momento maior que no pior momento',say('eva',2),say('eva',1),'"Pelo que entendi, o melhor momento do dia ficou com nota maior que o pior. Pode me contar quando a dor é mais forte e quando é mais fraca?"');
  if(e[0]<e[2]) add('Contradição','Dor em repouso menor que no melhor momento do dia',say('eva',0),say('eva',2),'"Você marcou menos dor agora do que no melhor momento do dia. Hoje está melhor que o habitual?"');
 }
 // 2) Escadas
 cross('Subir escadas',[src('lysholm',6,0,3),src('lefs',12,4,0),src('wiq',11,0,4),src('fiqr',5,0,10),src('haq',8,0,3)],'"Me explica como é subir escada no seu dia a dia: você sobe sozinho, segurando no corrimão, um degrau por vez?"');
 // 3) Agachar
 cross('Agachar',[src('lysholm',7,0,3),src('lefs',5,4,0)],'"Você consegue agachar, por exemplo para pegar algo no chão? Até onde?"');
 // 4) Caminhar dentro de casa / distância curta
 cross('Caminhar dentro de casa',[src('lefs',3,4,0),src('wiq',0,0,4)],'"Dentro de casa, como você anda? Precisa se apoiar em móveis ou em alguém?"');
 cross('Caminhar dois quarteirões',[src('lefs',10,4,0),src('wiq',4,0,4)],'"Quanto você consegue andar na rua antes de precisar parar?"');
 // 5) Caminhar longa distância
 {const longNone=[src('lefs',11,4,0),src('whodas',6,0,4),src('odi',3,0,5)].filter(x=>x&&x.state==='none');
  const shortMax=[src('wiq',6,0,4),src('wiq',4,0,4)].filter(x=>x&&x.state==='max');
  const r=get('rmdq');
  if(longNone.length&&shortMax.length) add('Contradição','Caminhada: sem dificuldade para 1 km, mas incapaz em distância menor',say(longNone[0].k,longNone[0].i),say(shortMax[0].k,shortMax[0].i),'"Quanto você consegue andar de verdade, sem parar? Pode me dar um exemplo de um lugar onde vai a pé?"');
  if(longNone.length&&r&&r[16]===1) add('Contradição','Caminhada: sem dificuldade para 1 km, mas só caminha distâncias curtas',say(longNone[0].k,longNone[0].i),say('rmdq',16),'"Quanto você consegue andar de verdade, sem parar?"');
  if(longNone.length&&r&&r[23]===1) add('Contradição','Caminha 1 km sem dificuldade, mas fica na cama a maior parte do tempo',say(longNone[0].k,longNone[0].i),say('rmdq',23),'"Como é um dia normal seu, da hora que acorda até a hora de dormir?"');}
 // 6) Ficar em pé
 {const w=get('whodas'), r=get('rmdq');
  const l=src('lefs',13,4,0);
  if(l&&l.state==='none'&&w&&w[0]===4) add('Contradição','Ficar em pé: sem dificuldade por 1 hora, mas incapaz por 30 minutos',say('lefs',13),say('whodas',0),'"Por quanto tempo você consegue ficar em pé, por exemplo numa fila?"');
  if(w&&w[0]===0&&r&&r[9]===1) add('Contradição','Ficar em pé: sem dificuldade, mas só fica em pé por períodos curtos',say('whodas',0),say('rmdq',9),'"Por quanto tempo você consegue ficar em pé, por exemplo numa fila?"');}
 // 7) Vestir-se
 {const w=get('whodas'), r=get('rmdq'), s=get('spadi');
  if(w&&w[8]===0&&r&&r[18]===1) add('Contradição','Vestir-se: nenhuma dificuldade, mas se veste com ajuda de outras pessoas',say('whodas',8),say('rmdq',18),'"Como você se veste hoje? Alguém te ajuda em alguma parte, como calça, meia ou sapato?"');
  if(w&&w[8]===0&&s){ const i=[7,8,9].find(i=>s[i]>=9); if(i!==undefined) add('Contradição','Vestir-se: nenhuma dificuldade, mas dificuldade máxima no ombro para se vestir',say('whodas',8),say('spadi',i),'"Como você se veste hoje? Usa o outro braço ou alguém te ajuda?"'); }
  const l=get('lefs'); if(l&&l[4]===4&&r&&r[15]===1) add('Contradição','Colocar meias: nenhuma dificuldade num questionário e problema no outro',say('lefs',4),say('rmdq',15),'"Como você faz para colocar meia e sapato?"');}
 cross('Vestir-se',[src('whodas',8,0,4),src('haq',0,0,3)],'"Como você se veste hoje? Alguém te ajuda em alguma parte?"');
 cross('Lavar as costas',[src('quickdash',3,0,4),src('spadi',6,0,10)],'"Como você faz para lavar as costas no banho? Usa o outro braço, uma bucha com cabo, ou alguém ajuda?"');
 cross('Ficar em pé',[src('odi',5,0,5),src('whodas',0,0,4)],'"Por quanto tempo você consegue ficar em pé, por exemplo numa fila?"');
 cross('Cuidados pessoais',[src('odi',1,0,5),src('whodas',8,0,4)],'"Como você toma banho e se veste hoje? Alguém te ajuda?"');
 // 8) Virar na cama
 cross('Virar na cama',[src('lefs',19,4,0),(()=>{const r=get('rmdq'); return r&&Number.isInteger(r[13])?{k:'rmdq',i:13,state:r[13]===1?'max':'none'}:null;})()],'"À noite, como é para você se virar na cama?"');
 // 9) Mapa de dor x questionário da região
 {const n=get('nmq'), w=get('wpi');
  const noPain=(ni,wi)=>{ const a=n&&n[ni]&&n[ni].y12===0; const b=w&&wi.length&&wi.every(i=>w[i]===0); return a?{t:'Questionário Nórdico: sem sintomas em "'+QUESTIONNAIRES.nmq.items[ni]+'" nos últimos 12 meses'}:b?{t:'Mapa de dor (WPI): sem dor nessa região nos últimos 7 dias'}:null; };
  const r=get('rmdq'); if(r&&r[12]===1){ const np=noPain(5,[16]); if(np) add('Contradição','Dor lombar quase o tempo todo, mas o mapa de dor não marca a região',say('rmdq',12),np.t,'"Onde exatamente dói? Pode me mostrar no seu corpo?"'); }
  const ly=get('lysholm'); if(ly&&ly[4]>=3){ const np=noPain(7,[]); if(np) add('Contradição','Dor marcada no joelho, mas o mapa de dor não marca o joelho',say('lysholm',4),np.t,'"Onde exatamente dói? A dor é no joelho ou em outro lugar da perna?"'); }
  const s=get('spadi'); if(s){ const m=s.slice(0,5).filter(Number.isInteger); if(m.length&&m.reduce((a,b)=>a+b,0)/m.length>=7){ const np=noPain(1,[1,5]); if(np) add('Contradição','Dor forte no ombro, mas o mapa de dor não marca o ombro','SPADI: média de dor '+(m.reduce((a,b)=>a+b,0)/m.length).toFixed(1)+'/10',np.t,'"Onde exatamente dói? Pode me mostrar?"'); } }
  const b=get('bctq'); if(b){ const v=b.slice(0,11).filter(Number.isInteger).map(x=>x+1); if(v.length&&v.reduce((a,c)=>a+c,0)/v.length>=4){ const np=noPain(4,[]); if(np) add('Contradição','Sintomas intensos na mão, mas o mapa de dor não marca punho/mão','BCTQ: gravidade dos sintomas '+(v.reduce((a,c)=>a+c,0)/v.length).toFixed(1)+'/5',np.t,'"Onde você sente o formigamento e a dor?"'); } }}
 // 10) Trabalho
 {const ic=get('ict'), w=get('whodas');
  if(ic&&ic[1]>=8){ const lastOpt=QUESTIONNAIRES.ict.data[5][1].length-1;
   if(ic[5]===lastOpt) add('Contradição','Nota alta para capacidade de trabalho, mas se considera totalmente incapaz',say('ict',1),say('ict',5),'"De 0 a 10, como está hoje sua capacidade para o seu trabalho? Me explica o que você ainda consegue fazer nele."');
   if(w&&w[11]===4) add('Contradição','Nota alta para capacidade de trabalho, mas dificuldade extrema no trabalho',say('ict',1),say('whodas',11),'"Me explica como está o seu dia a dia no trabalho hoje."'); }
  if(ic&&ic[1]<=2&&w&&w[11]===0) add('Contradição','Nota muito baixa para capacidade de trabalho, mas nenhuma dificuldade no trabalho',say('ict',1),say('whodas',11),'"Me explica como está o seu dia a dia no trabalho hoje."');}
 // 11) PSFS (atividade escolhida pelo paciente) x questionários
 {const ps=get('psfs');
  if(ps) ps.forEach((a,ai)=>{ if(!a||a.skipped||!a.activity) return; const t=a.activity.toLowerCase(), sc=a.score;
   const topics=[[/caminh|andar/,[src('wiq',6,0,4),src('lefs',11,4,0),src('whodas',6,0,4)]],[/escad|degrau/,[src('lysholm',6,0,3),src('lefs',12,4,0),src('wiq',11,0,4)]],[/agach|abaix/,[src('lysholm',7,0,3),src('lefs',5,4,0)]],[/vest|roupa/,[src('whodas',8,0,4)]],[/em p[eé]|ficar de p/,[src('whodas',0,0,4),src('lefs',13,4,0)]]];
   topics.forEach(([re,list])=>{ if(!re.test(t)) return; const s=list.filter(Boolean);
    const max=s.find(x=>x.state==='max'), none=s.find(x=>x.state==='none');
    const psfsTxt='PSFS, atividade "'+a.activity+'": nota '+sc+'/10 (0 = não consegue, 10 = normal)';
    if(sc>=8&&max) add('Contradição','Atividade escolhida pelo paciente: quase normal no PSFS, mas incapaz em outro questionário',psfsTxt,say(max.k,max.i),'"Você deu nota '+sc+' para '+a.activity+'. Lembrando que no PSFS nota alta quer dizer que consegue fazer. Era isso mesmo?"');
    if(sc<=2&&none) add('Contradição','Atividade escolhida pelo paciente: quase incapaz no PSFS, mas sem dificuldade em outro questionário',psfsTxt,say(none.k,none.i),'"Você deu nota '+sc+' para '+a.activity+'. No PSFS nota baixa quer dizer que não consegue fazer. Era isso mesmo?"');
   }); });}
 // 12) Padrão de resposta: tudo igual e rapidez
 Object.entries(R).forEach(([k,r])=>{
  if(k.startsWith('__')||!r||effectiveStatus(k,r)!=='VALID_OFFICIAL') return;
  const q=QUESTIONNAIRES[k], a=r.rawAnswers; if(!q||!Array.isArray(a)) return;
  if(q.type==='likert'&&a.length>=8){ const ints=a.filter(Number.isInteger); if(ints.length===a.length&&ints.every(v=>v===ints[0])) add('Padrão','Todas as respostas iguais em '+name(k),'As '+a.length+' perguntas foram respondidas com a mesma opção: "'+optText(k,0,ints[0])+'"','','"Ficou alguma dúvida nas perguntas de '+name(k)+'? Vamos revisar algumas juntos?"'); }
  const sec=r.timing&&r.timing.seconds, n=a.length;
  if(sec&&n>=6&&sec/n<3) add('Padrão','Respondido muito rápido: '+name(k),n+' perguntas em '+sec+' segundos (menos de 3 segundos por pergunta)','','"Conseguiu ler todas as perguntas com calma? Vamos revisar algumas juntos?"');
 });
 // 13) Atenção clínica (não é contradição)
 {const ph=get('phq9'); if(ph&&ph[8]>0) flags.unshift({nivel:'Atenção',titulo:'PHQ-9: pensamentos de se ferir ou de morte (item 9)',detalhe:[say('phq9',8)],pergunta:'Requer abordagem clínica direta e cuidadosa, e orientação de busca de cuidado em saúde mental (CVV 188).'});}
 return flags;
}
function flagsHtml(p){
 const f=consistencyFlags(p);
 const head=`<div class="sname">Pontos para esclarecer${f.length?' ('+f.length+')':''}</div><div class="sdetail">Visível só para você. Divergência não é prova de exagero: use para perguntar e esclarecer na teleconsulta.</div>`;
 if(!f.length) return `<div class="score-line">${head}<p class="enviada">${ico('certo')}Nenhuma divergência encontrada entre as respostas.</p></div>`;
 const cor={'Atenção':'atencao','Contradição':'contradicao','Padrão':'padrao'};
 return `<div class="score-line">${head}${f.map(x=>`<div class="ponto ${cor[x.nivel]}"><div class="ponto-nivel">${x.nivel}</div><h3>${escapeHtml(x.titulo)}</h3>${x.detalhe.map(d=>`<p>• ${escapeHtml(d)}</p>`).join('')}<p><strong>Pergunta sugerida:</strong> ${escapeHtml(x.pergunta)}</p></div>`).join('')}</div>`;
}
function flagsLines(p){
 const f=consistencyFlags(p); if(!f.length) return [];
 const L=['='.repeat(60),'PONTOS PARA ESCLARECER (uso interno do avaliador)','Divergências entre respostas. Não constituem conclusão sobre exagero, simulação ou credibilidade; servem para orientar o esclarecimento com o periciando.','='.repeat(60)];
 f.forEach((x,i)=>{ L.push((i+1)+'. ['+x.nivel+'] '+x.titulo); x.detalhe.forEach(d=>L.push('   - '+d)); L.push('   Pergunta sugerida: '+x.pergunta,''); });
 return L;
}

const HAQ_AIDS_REMINDER='A tese de Ferraz (1990) diz que, quando o paciente faz a atividade com apoio, bengala ou órtese, a nota do componente sobe automaticamente para 3. No HAQ-DI de Stanford, a mesma regra sobe para 2, não para 3. Como o formulário não tem a seção perguntando sobre dispositivos, o site não aplica esse ajuste. Se o paciente usar bengala ou órtese, considere no laudo, citando a regra da tese.';
function haqReminderHtml(p){
 if(!(p&&p.responses&&p.responses.haq)) return '';
 return `<div class="aviso ambar curto"><strong>Lembrete para o laudo (HAQ):</strong> ${HAQ_AIDS_REMINDER}</div>`;
}
/* Explicações simples embaixo das perguntas (ITEM_HELP). Ao concluir, cada questionário guarda em r.help os números das
   perguntas que mostraram explicação e a data dos textos. A frase do laudo sai só desse registro: sem registro, não se afirma nada. */
function helpShown(k){ return {version:ITEM_HELP_DATE,items:Object.keys(ITEM_HELP[k]||{}).map(i=>+i+1)}; }
function helpItems(r){ const n=Array.isArray(r&&r.rawAnswers)?r.rawAnswers.length:0, h=r&&r.help; return h&&Array.isArray(h.items)?[...new Set(h.items)].filter(x=>Number.isInteger(x)&&x>0&&x<=n):null; }
function juntaE(a){ return a.length<2?a.join(''):a.slice(0,-1).join(', ')+' e '+a[a.length-1]; }
function helpNote(p){
 const com=[],sem=[];
 instrumentEntries(p&&p.responses).forEach(([k,r])=>{
  const q=QUESTIONNAIRES[k], nome=k==='quickdash_trab'?'QuickDASH (módulo trabalho)':q?nomeCurto(q):k, itens=helpItems(r);
  if(!itens){ const d=new Date((r&&(r.answeredAt||r.completedAt))||NaN); sem.push(nome+(isNaN(d)?'':' (respondido em '+d.toLocaleDateString('pt-BR')+')')); }
  else if(itens.length) com.push(nome+(itens.length===r.rawAnswers.length?' (nas '+itens.length+' perguntas)':' (em '+itens.length+' das '+r.rawAnswers.length+' perguntas)'));
 });
 if(!com.length) return null;
 const v=com.length>1;
 return {frase:'Durante o preenchimento, apareceram na tela explicações em linguagem simples, aprovadas pelo fisioterapeuta, abaixo de perguntas '+(v?'destes questionários':'deste questionário')+': '+juntaE(com)+'. As explicações não fazem parte '+(v?'dos questionários':'do questionário')+' e não alteraram as perguntas, as opções de resposta nem o cálculo das notas.',
  sem:sem.length?'Não cite as explicações para '+juntaE(sem)+': '+(sem.length>1?'esses questionários não têm':'esse questionário não tem')+' registro do que apareceu na tela.':''};
}
function helpNoteHtml(p){
 const n=helpNote(p); if(!n) return '';
 return `<div class="aviso azul curto"><strong>Frase para o laudo (explicações nas perguntas):</strong> ${escapeHtml(n.frase)}</div>${n.sem?`<div class="aviso ambar curto"><strong>Atenção:</strong> ${escapeHtml(n.sem)}</div>`:''}`;
}
const CUSTOM_KEY='__custom';
function customOf(p){ const c=p&&p.responses&&p.responses[CUSTOM_KEY]; return (c&&Array.isArray(c.questions)&&c.questions.length)?c:null; }
function instrumentEntries(resp){ return Object.entries(resp||{}).filter(([k])=>k!==CUSTOM_KEY); }
function customLines(c){
 if(!c) return [];
 const out=['='.repeat(60),'PERGUNTAS ESPECÍFICAS DO CASO',c.answeredAt?'Respondidas em: '+new Date(c.answeredAt).toLocaleString('pt-BR'):((c.answers||[]).filter(Boolean).length?'Parcial: '+(c.answers||[]).filter(Boolean).length+' de '+c.questions.length+' respondidas.':'Ainda não respondidas pelo paciente.'),'='.repeat(60)];
 c.questions.forEach((q,i)=>{ out.push((i+1)+'. '+q,'Resposta: '+((c.answers&&c.answers[i])||'(sem resposta)'),''); });
 return out;
}
function customHtml(p){
 const c=customOf(p); if(!c) return '';
 const body=c.questions.map((q,i)=>`<div class="linha"><strong>${i+1}. ${escapeHtml(q)}</strong><span>${c.answers&&c.answers[i]?escapeHtml(c.answers[i]):'sem resposta'}</span></div>`).join('');
 return `<div class="score-line"><div class="sname">Perguntas específicas do caso</div><div class="sdetail">${c.answeredAt?'Respondidas em '+new Date(c.answeredAt).toLocaleString('pt-BR'):((c.answers||[]).filter(Boolean).length?(c.answers||[]).filter(Boolean).length+' de '+c.questions.length+' respondidas até agora':'Aguardando resposta do paciente')}</div>${body}</div>`;
}
function customPending(){ const c=state.responsesLocal&&state.responsesLocal[CUSTOM_KEY]; return !!(c&&Array.isArray(c.questions)&&c.questions.length&&!c.answeredAt); }
const SpeechRec = (typeof window!=='undefined') && (window.SpeechRecognition||window.webkitSpeechRecognition);
let activeRec=null, activeRecIdx=null;
function stopDictation(){ const r=activeRec; activeRec=null; activeRecIdx=null; if(r){ try{r.stop();}catch(e){} } }

function buildReportText(p){
 const lines=['AVALIAÇÃO FUNCIONAL — '+p.name,'Registro criado em: '+new Date(p.created_at).toLocaleString('pt-BR'),''];
 instrumentEntries(p.responses).forEach(([k,r])=>lines.push('='.repeat(60),(effectiveStatus(k,r)==='LEGACY_INVALID'?LEGACY_INSTRUMENTS[k]?.title:QUESTIONNAIRES[k]?.title)||k,'Status: '+statusLabel(effectiveStatus(k,r)),...responseLines(k,r),''));
 if(p.responses&&p.responses.haq) lines.push('LEMBRETE PARA O LAUDO (HAQ): '+HAQ_AIDS_REMINDER,'');
 const help=helpNote(p);
 if(help) lines.push('FRASE PARA O LAUDO (explicações nas perguntas): '+help.frase,...(help.sem?['ATENÇÃO: '+help.sem]:[]),'');
 lines.push(...customLines(customOf(p)));
 lines.push(...ifbrLines(p));
 lines.push(...flagsLines(p));
 return lines.join('\n');
}

/* Formulários ativos e schemas históricos sem textos dos itens bloqueados.
   LEGACY_SCHEMA preserva comprimento/índices, não uma versão para aplicação.
   Nenhum registro persistido é alterado ou recalculado. */
const LEGACY_SCHEMA = {
 "odi": {
  "type": "sections",
  "options": [
   6,
   6,
   6,
   6,
   6,
   6,
   6,
   6,
   6,
   6
  ]
 },
 "ndi": {
  "type": "sections",
  "options": [
   6,
   6,
   6,
   6,
   6,
   6,
   6,
   6,
   6,
   6
  ]
 },
 "tsk13": {
  "type": "likert",
  "options": [
   4,
   4,
   4,
   4,
   4,
   4,
   4,
   4,
   4,
   4,
   4,
   4,
   4
  ]
 },
 "quickdash": {
  "type": "likert",
  "options": [
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5
  ]
 },
 "whodas": {
  "type": "likert",
  "options": [
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5
  ]
 },
 "dn4": {
  "type": "yesno",
  "options": [
   2,
   2,
   2,
   2,
   2,
   2,
   2
  ]
 },
 "fabq": {
  "type": "likert",
  "options": [
   7,
   7,
   7,
   7,
   7,
   7,
   7
  ]
 },
 "pcs": {
  "type": "likert",
  "options": [
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5
  ]
 },
 "rmdq": {
  "type": "yesno",
  "options": [
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2
  ]
 },
 "mjoa": {
  "type": "sections",
  "options": [
   6,
   8,
   4,
   4
  ]
 },
 "wiq": {
  "type": "likert",
  "options": [
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5
  ]
 },
 "lefs": {
  "type": "likert",
  "options": [
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5
  ]
 },
 "sfi": {
  "type": "sections",
  "options": [
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5
  ]
 },
 "ict": {
  "type": "sections",
  "options": [
   3,
   11,
   5,
   5,
   6,
   6,
   5,
   3,
   5,
   5,
   5
  ]
 },
 "fiqr": {
  "type": "sections",
  "options": [
   11,
   11,
   11,
   11,
   11,
   11,
   11,
   11,
   11,
   11,
   11,
   11,
   11,
   11,
   11,
   11,
   11,
   11,
   11,
   11,
   11
  ]
 },
 "wpi": {
  "type": "yesno",
  "options": [
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   2
  ]
 },
 "sss": {
  "type": "sections",
  "options": [
   4,
   4,
   4,
   4
  ]
 },
 "hoos": {
  "type": "likert",
  "options": [
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5
  ]
 },
 "koos": {
  "type": "likert",
  "options": [
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5
  ]
 },
 "fss": {
  "type": "likert",
  "options": [
   7,
   7,
   7,
   7,
   7,
   7,
   7,
   7,
   7
  ]
 },
 "psqi": {
  "type": "sections",
  "options": [
   4,
   4,
   4,
   4,
   4,
   4,
   4
  ]
 },
 "hit6": {
  "type": "likert",
  "options": [
   5,
   5,
   5,
   5,
   5,
   5
  ]
 },
 "fabqpa": {
  "type": "likert",
  "options": [
   7,
   7,
   7,
   7
  ]
 },
 "comi": {
  "type": "sections",
  "options": [
   11,
   11,
   5,
   5,
   5,
   4,
   2
  ]
 },
 "hads": {
  "type": "likert",
  "options": [
   4,
   4,
   4,
   4,
   4,
   4,
   4,
   4,
   4,
   4,
   4,
   4,
   4,
   4
  ]
 },
 "csi": {
  "type": "likert",
  "options": [
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5
  ]
 },
 "orebro": {
  "type": "sections",
  "options": [
   8,
   11,
   11,
   5,
   11,
   11,
   11,
   11,
   11,
   11
  ]
 },
 "ess": {
  "type": "likert",
  "options": [
   4,
   4,
   4,
   4,
   4,
   4,
   4,
   4
  ]
 },
 "chalder": {
  "type": "likert",
  "options": [
   4,
   4,
   4,
   4,
   4,
   4,
   4,
   4,
   4,
   4,
   4
  ]
 },
 "sf36": {
  "type": "sections",
  "options": [
   3,
   3,
   3,
   3,
   3,
   3,
   3,
   3,
   3,
   3,
   2,
   2,
   2,
   2,
   2,
   2,
   2,
   6,
   6,
   6,
   6,
   5,
   5,
   6,
   5,
   6,
   6,
   6,
   6,
   6,
   5,
   5,
   5,
   5,
   5
  ]
 },
 "masq": {
  "type": "likert",
  "options": [
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5,
   5
  ]
 }
};
const ICT_DISEASE_CATEGORIES = Object.freeze(['Nenhuma','1 doença','2 doenças','3 doenças','4 doenças','5 ou mais doenças']);
/* Explicações que aparecem ABAIXO da pergunta. Não fazem parte do questionário: pergunta, opções e contas não mudam.
   Sinal no começo: "!" = Para responder; "=" = sem título; sem sinal = Em outras palavras. */
const ITEM_HELP_DATE='21/12/2026'; // data em que estes textos entraram no site; trocar quando os textos mudarem
const ITEM_HELP = {
 odi:{0:"!Escolha a frase que mais parece com você HOJE. Se duas frases parecerem certas, escolha a que descreve melhor o seu problema.",2:"“Convenientemente posicionados” quer dizer num lugar fácil de pegar, como em cima de uma mesa.",6:"“Perturbado” quer dizer atrapalhado. “Ocasionalmente” quer dizer de vez em quando.",7:"!Se não tem vida sexual por um motivo que não é a dor, ou se preferir não responder, toque em “Deixar este item sem resposta”.",8:"Vida social é estar com outras pessoas: visitar, passear, ir a festas. “Ao meu lar” quer dizer só em casa.",9:"Aqui é andar de ônibus, carro ou táxi, não a pé. O tempo nas respostas é o do trajeto."},
 quickdash:{0:"!Pense na semana passada. Não importa qual mão ou braço você usa: responda sobre a sua habilidade de fazer a atividade.",1:"!Se você não fez isso na semana passada, responda a dificuldade que teria se fizesse.",2:"!Se você não fez isso na semana passada, responda a dificuldade que teria se fizesse.",3:"!Se você não fez isso na semana passada, responda a dificuldade que teria se fizesse.",4:"!Se você não fez isso na semana passada, responda a dificuldade que teria se fizesse.",5:"!Se você não fez isso na semana passada, responda a dificuldade que teria se fizesse.",8:"=Agora: a gravidade dos sintomas na semana passada."},
 haq:{0:"!Pense na última semana. Escolha a resposta que mais combina com você. Se usa aparelho ou adaptação, responda como faz com ele e avise o fisioterapeuta.",2:"É levantar de uma cadeira comum, sem braços, e ficar em pé.",8:"=Você é capaz de: subir 5 degraus?",12:"2,5 quilos é a metade de um saco de arroz de 5 quilos.",15:"É abrir de novo um vidro que já foi aberto antes.",17:"É fazer compras perto de casa."},
 fiqr:{0:"!Quanto a fibromialgia dificultou essa atividade nos últimos 7 dias? 0 = sem dificuldade; 10 = muita dificuldade (ou não conseguiu fazer).",9:"Nos últimos 7 dias, a fibromialgia impediu você de terminar a maior parte do que precisava fazer? 0 = nunca; 10 = sempre.",10:"Nos últimos 7 dias, os sintomas tomaram conta de você por inteiro? 0 = nunca; 10 = sempre.",11:"=Agora: a intensidade dos sintomas nos últimos 7 dias. Em todas estas, 0 = melhor situação e 10 = pior situação.",12:"“Disposição” é energia. Atenção: 0 é muita energia e 10 é sem energia.",13:"Rigidez é o corpo duro, difícil de mexer.",14:"!Atenção: 0 é acordar descansado e 10 é acordar muito cansado.",16:"!Atenção: 0 é memória boa e 10 é memória muito fraca.",18:"É o quanto o seu corpo dói com pouca coisa, como um toque ou um aperto.",19:"Equilíbrio é ficar firme, sem balançar nem cair. Atenção: 0 é sem desequilíbrio e 10 é desequilíbrio grave.",20:"O quanto barulho alto, luz forte, cheiro ou frio incomodam você."},
 bctq:{1:"“Noite típica” é uma noite comum, como a maioria das suas noites.",4:"De dia, quando a dor vem, quanto tempo ela costuma durar?",5:"Adormecimento é a mão dormente: você sente menos do que o normal, ou não sente nada.",7:"Formigamento é a sensação de formiguinhas andando na mão.",8:"Vale qualquer um dos dois, à noite: mão dormente ou mão formigando.",11:"!Num dia típico, durante as duas últimas semanas, os sintomas da sua mão ou punho têm causado alguma dificuldade em fazer esta atividade? Se a mão com o problema não é a que você usa para escrever, toque em “Deixar este item sem resposta”.",12:"!Num dia típico, durante as duas últimas semanas, os sintomas da sua mão ou punho têm causado alguma dificuldade em fazer esta atividade?",13:"!Num dia típico, durante as duas últimas semanas, os sintomas da sua mão ou punho têm causado alguma dificuldade em fazer esta atividade?",14:"!Num dia típico, durante as duas últimas semanas, os sintomas da sua mão ou punho têm causado alguma dificuldade em fazer esta atividade?",15:"!Num dia típico, durante as duas últimas semanas, os sintomas da sua mão ou punho têm causado alguma dificuldade em fazer esta atividade?",16:"!Num dia típico, durante as duas últimas semanas, os sintomas da sua mão ou punho têm causado alguma dificuldade em fazer esta atividade?",17:"!Num dia típico, durante as duas últimas semanas, os sintomas da sua mão ou punho têm causado alguma dificuldade em fazer esta atividade?",18:"!Num dia típico, durante as duas últimas semanas, os sintomas da sua mão ou punho têm causado alguma dificuldade em fazer esta atividade?"},
 lysholm:{0:"Você manca (anda puxando a perna) por causa do joelho?",1:"Você precisa de bengala ou muleta para andar? “Impossível” quer dizer que não dá para pisar com essa perna.",2:"O joelho \"trava\" (fica preso e não dobra ou não estica) de repente? A última opção só vale se o joelho ficou travado durante um exame médico.",3:"O joelho \"falseia\" (falha, como se fosse sair do lugar ou fazer você cair)? Quando isso acontece?",4:"Quando a dor no joelho aparece? “Inconstante” é a que vai e volta. “Marcada” é a dor forte.",5:"Quando o joelho incha?",6:"Como é subir escadas por causa do joelho?",7:"Como é agachar por causa do joelho? \"Não além de 90 graus\" quer dizer que você só consegue agachar até a metade."},
 eva:{0:"!Pense em como está sua dor agora mesmo, neste momento, sem fazer nenhum esforço.",1:"!Pense no momento em que a dor costuma ficar mais forte no seu dia (para muita gente, é de manhã ao levantar, ou à noite).",2:"!Pense no momento em que a dor costuma ficar mais fraca, ou quase não aparece.",3:"!Imagine fazendo a atividade mais pesada do seu trabalho (levantar peso, ficar em pé muito tempo, repetir o mesmo movimento) e dê a nota de dor que você sentiria nessa hora."},
 tsk13:{1:"“Esse medo” é o medo de se machucar fazendo exercício. Quem concorda acha que, se enfrentasse esse medo, a dor aumentaria. Quem discorda acha que não.",3:"“Condição médica” é o seu problema de saúde. Quem concorda acha que os outros não levam esse problema a sério. Quem discorda acha que levam.",7:"Quem concorda acha que, para a dor não piorar, o mais seguro é evitar todo movimento desnecessário. Quem discorda acha que não.",8:"Quem concorda acha que sente tanta dor porque tem algo perigoso de verdade acontecendo no corpo. Quem discorda acha que não.",10:"Quem concorda acha que não é seguro fazer atividade física com um problema igual ao seu. Quem discorda acha que é seguro."},
 spadi:{1:"“Gravidade da sua dor” é o quanto doeu. “Braço afetado” é o braço que tem o problema.",5:"!Agora a nota é da dificuldade, não da dor: 0 é sem dificuldade e 10 é não conseguiu fazer."},
 whodas:{0:"!Dificuldade é precisar de mais esforço, sentir dor ou incômodo, fazer mais devagar ou de outro jeito. Se teve dias bons e ruins, pense na média.",1:"É cuidar da casa e das pessoas da família. Vale também pagar contas, fazer consertos, cuidar do quintal e buscar filhos na escola.",2:"Vale aprender qualquer coisa nova: um serviço no trabalho, um conserto em casa, um jogo. Pense no quanto foi difícil aprender e lembrar depois.",3:"São festas, igreja, feiras, reuniões do bairro, esporte, lazer. Compare com a maioria das pessoas do lugar onde você mora.",4:"O quanto os problemas de saúde mexeram com os seus sentimentos. Vale qualquer um: raiva, tristeza, arrependimento, gratidão.",5:"É prestar atenção em uma coisa só por 10 minutos, como ler, escrever ou fazer um serviço. Pense em um dia comum.",6:"1 quilômetro são 1.000 metros, uns 10 quarteirões. Pense em como você costuma andar, mesmo que seja com apoio.",7:"É lavar o corpo todo no banho, do jeito que você costuma, já com a ajuda ou o apoio que você tem.",8:"Vale tudo: pegar a roupa no armário, vestir a parte de cima e a de baixo, abotoar e amarrar.",9:"É chegar, conversar e se entender com quem você não conhece: numa loja, num atendimento ou pedindo informação na rua.",10:"É manter contato, conversar, convidar os amigos e ir quando eles convidam.",11:"Vale chegar no horário, seguir ordens, organizar o serviço e dar conta do que esperam de você."},
 dn4:{0:"A dor parece que queima ou arde.",1:"A dor parece um frio que dói, como quando se encosta no gelo.",2:"A dor parece um choque.",3:"Parece que tem formiguinhas andando no lugar da dor.",4:"Parece que estão espetando o lugar da dor com alfinete ou agulha.",5:"É sentir o lugar da dor dormente, como se estivesse anestesiado."},
 fabq:{0:"Atividade física aqui é, por exemplo, curvar o corpo, levantar peso, andar ou dirigir. Quem concorda acha que algo assim causou a dor. Quem discorda acha que não.",2:"“Afetar” aqui é fazer mal. Quem concorda acha que a atividade física pode fazer mal às suas costas. Quem discorda acha que não.",3:"Quem concorda acha que não deve fazer atividade física que pode piorar a dor, mesmo que consiga. Quem discorda acha que pode fazer.",4:"“Não posso” quer dizer que você não consegue fazer.",6:"“Agravou” quer dizer que fez piorar.",7:"“Reivindicação” é um pedido. Quem concorda tem um pedido de pensão por causa da dor. Quem discorda não tem.",11:"Quem concorda acha que não deve fazer o trabalho normal com a dor do jeito que está, mesmo que consiga. Quem discorda acha que pode fazer.",12:"“Não posso” quer dizer que, com a dor do jeito que está, você não consegue fazer o trabalho normal.",13:"Quem concorda acha que só dá para fazer o trabalho normal depois de tratar a dor. Quem discorda acha que dá para fazer antes.",14:"Quem concorda acha que daqui a 3 meses ainda não vai estar no trabalho normal. Quem discorda acha que vai.",15:"Quem concorda acha que nunca mais vai ter condição de voltar ao seu trabalho. Quem discorda acha que um dia vai."},
 rmdq:{2:"“Habitual” quer dizer de costume.",3:"Por causa das costas, você parou de fazer todos os serviços de casa que costuma fazer?",7:"Por causa das costas, você pede para outras pessoas fazerem coisas no seu lugar?",8:"“Habitual” quer dizer de costume.",9:"Por causa das costas, você só fica em pé por pouco tempo?",14:"Apetite é a vontade de comer. A dor nas costas diminuiu a sua vontade de comer?",17:"As costas atrapalham o seu sono?",22:"“Habitual” quer dizer de costume."},
 wiq:{0:"!Responda o quanto foi difícil no último mês. “Incapaz” quer dizer que você não consegue.",7:"É andar um quarteirão bem devagar, como quem passeia.",8:"É andar um quarteirão num passo médio, nem devagar nem depressa.",9:"É andar um quarteirão com pressa, sem correr.",10:"É correr um quarteirão devagar, sem disparar."},
 lefs:{7:"São as atividades em casa que pedem pouco esforço.",8:"São as atividades em casa que pedem muito esforço.",11:"1 quilômetro são 1.000 metros, uns 10 quarteirões.",15:"Terreno plano é chão reto. Se você não corre, responda como seria se corresse hoje.",16:"É correr em chão com buracos, pedras ou desníveis. Se você não corre, responda como seria hoje.",17:"É correr depressa e virar de repente para outro lado. Se você não corre, responda como seria hoje.",18:"!Se você não faz isso, responda como seria se fizesse hoje."},
 sfi:{5:"O problema na coluna atrapalha o seu dia a dia, como o trabalho e o contato com as pessoas?",8:"Por causa da coluna, você só consegue ficar em pé por pouco tempo?"},
 nmq:{0:"“Impedido(a)” quer dizer que o problema não deixou você fazer as suas atividades normais.",2:"É a parte de cima das costas, na altura das costelas.",5:"É a parte de baixo das costas, na altura da cintura.",6:"Vai do quadril até a coxa, acima do joelho."},
 ict:{0:"Esforço mental é usar mais a cabeça. Esforço físico é usar mais o corpo.",1:"10 é como na época em que você trabalhou melhor. 0 é não conseguir trabalhar. Que nota você dá para a sua fase atual?",2:"O quanto o seu corpo dá conta do esforço que o trabalho pede.",3:"O quanto a sua cabeça dá conta do que o trabalho pede, como entender, resolver e decidir.",4:"!Conte só o que você tem agora. “Minha opinião”: você acha que tem. “Diagnóstico médico”: um médico confirmou.",5:"“Impedimento” é algo que atrapalha ou impede o trabalho.",6:"Conte os dias inteiros sem trabalhar por problema de saúde, consulta ou exame, nos últimos 12 meses.",7:"Pela sua saúde, você acha que daqui a 2 anos vai conseguir fazer o trabalho que faz hoje?",9:"“Alerta” quer dizer atento.",10:"“Continuamente” quer dizer o tempo todo."},
 wpi:{15:"É a parte de cima das costas, na altura das costelas.",16:"É a parte de baixo das costas, na altura da cintura.",18:"Abdome é a barriga.",20:"Você dormiu, mas acordou com cansaço, como se não tivesse descansado.",21:"É ter dificuldade para pensar ou para lembrar das coisas.",23:"É dor ou cólica na parte de baixo da barriga, abaixo do umbigo.",25:"Esses sintomas aparecem com frequência há 3 meses ou mais?"},
 comi:{0:"“Distúrbios sensoriais” são o formigamento, as pontadas ou a dormência.",1:"“Quão severa” quer dizer o quanto a dor foi forte. 0 é sem dor e 10 é a pior dor que você pode imaginar.",2:"“Quão severa” quer dizer o quanto a dor foi forte. 0 é sem dor e 10 é a pior dor que você pode imaginar.",3:"“Interferiu” quer dizer atrapalhou.",4:"Imagine passar o resto da vida com os sintomas que você tem agora. Como você se sentiria?",6:"Aqui conte os dias em que, por causa das costas, você fez menos do que costuma.",7:"Aqui conte os dias em que as costas não deixaram você trabalhar, estudar ou fazer o serviço de casa."},
 phq9:{0:"É ter pouca vontade ou pouco gosto de fazer as coisas.",1:"“Sem perspectiva” quer dizer sem esperança.",2:"Vale qualquer um: ter dificuldade para pegar no sono ou para voltar a dormir quando acorda, ou dormir mais do que de costume.",4:"Vale qualquer um dos dois: ficar sem vontade de comer ou comer demais.",7:"Vale qualquer um dos dois: ficar tão devagar que os outros perceberam, ou não conseguir parar no lugar de tanta agitação."},
 gad7:{0:"“No limite” quer dizer muito tenso, com os nervos à flor da pele.",1:"A preocupação vem e você não consegue tirar da cabeça.",3:"É ter dificuldade para se acalmar e descansar.",5:"É ficar chateado ou irritado com facilidade."},
 pcl5:{0:"“Experiência estressante” é o pior acontecimento, aquele em que você pensou. Aqui: lembrar dele sem querer, várias vezes, e isso abalar você.",2:"É como se, por um momento, tudo estivesse acontecendo outra vez.",5:"É tentar não lembrar, não pensar ou não sentir nada sobre o que aconteceu.",6:"É evitar pessoas, lugares, conversas ou coisas que fazem lembrar do que aconteceu.",7:"É ter um branco: não conseguir lembrar de uma parte importante do que aconteceu.",8:"É acreditar em coisas muito ruins sobre você, sobre os outros ou sobre o mundo.",13:"É ter dificuldade para sentir coisas boas, como alegria ou amor.",16:"É ficar vigiando tudo, como se algo ruim pudesse acontecer.",17:"“Apreensivo” é ficar com medo do que pode acontecer. Vale também levar susto com facilidade."},
 csi:{1:"São os músculos duros e doloridos.",4:"“Prisão de ventre” é intestino preso. Vale qualquer um dos dois.",6:"É se incomodar com luz forte demais.",10:"“Ardência ao urinar” é arder na hora de fazer xixi.",17:"São os músculos do pescoço e dos ombros duros, contraídos.",21:"Na hora de dormir, as pernas incomodam e dá vontade de ficar mexendo.",23:"É ter passado, quando criança, por algo que abalou muito os seus sentimentos.",24:"É a parte de baixo da barriga, entre os ossos do quadril, até a virilha."},
 orebro:{0:"!Para ajudar na conta: 12 semanas são quase 3 meses, 24 semanas são quase 6 meses e 52 semanas são 1 ano.",2:"!Atenção: 0 é não consigo, por causa da dor. 10 é consigo, a dor não atrapalha.",3:"!Atenção: 0 é não consigo dormir, por causa da dor. 10 é consigo, a dor não atrapalha.",5:"O quanto se sentir deprimido incomodou você na semana passada.",6:"Dor persistente é a que não vai embora. Para você, qual o risco de a sua dor ficar assim?",7:"“Apto” quer dizer em condições. 0 é nenhuma chance de estar em condições de trabalhar daqui a 3 meses. 10 é chance muito grande.",8:"Quem dá nota alta acha que, se a dor aumenta, deve parar até ela diminuir. Quem dá nota baixa acha que não precisa parar.",9:"Quem dá nota alta acha que não deveria trabalhar nem fazer as coisas normais com a dor do jeito que está. Quem dá nota baixa acha que pode."},
 chalder:{0:"!“De costume” é o seu normal. Se o cansaço vem de muito tempo, compare com a última vez em que você se sentiu bem.",1:"!“De costume” é o seu normal. Se o cansaço vem de muito tempo, compare com a última vez em que você se sentiu bem.",2:"!“De costume” é o seu normal. Se o cansaço vem de muito tempo, compare com a última vez em que você se sentiu bem.",3:"!“De costume” é o seu normal. Se o cansaço vem de muito tempo, compare com a última vez em que você se sentiu bem.",4:"!“De costume” é o seu normal. Se o cansaço vem de muito tempo, compare com a última vez em que você se sentiu bem.",5:"!“De costume” é o seu normal. Se o cansaço vem de muito tempo, compare com a última vez em que você se sentiu bem.",6:"!“De costume” é o seu normal. Se o cansaço vem de muito tempo, compare com a última vez em que você se sentiu bem.",7:"!“De costume” é o seu normal. Se o cansaço vem de muito tempo, compare com a última vez em que você se sentiu bem.",8:"É querer dizer uma palavra e sair outra. Compare com o seu normal; se o cansaço é antigo, com a última vez em que se sentiu bem.",9:"É demorar para achar a palavra. Compare com o seu normal; se o cansaço é antigo, com a última vez em que se sentiu bem.",10:"!“De costume” é o seu normal. Se o cansaço vem de muito tempo, compare com a última vez em que você se sentiu bem."},
 sf36:{2:"“Vigorosas” quer dizer muito pesadas. “Esportes árduos” são esportes que cansam muito.",4:"“Mantimentos” são as compras do mercado.",5:"Cada lance de escada são uns 10 degraus seguidos.",6:"“Um lance de escada” são uns 10 degraus seguidos.",8:"1 quilômetro são 1.000 metros, uns 10 quarteirões.",12:"Por causa da saúde do corpo, você passou menos tempo no trabalho ou em outras atividades?",14:"Por causa da saúde do corpo, teve trabalho ou atividade que você não pôde fazer ou só fez em parte?",16:"Agora o motivo é o lado emocional, não o corpo: por isso você passou menos tempo no trabalho ou em outras atividades?",18:"Por causa do lado emocional, você fez as coisas com menos cuidado do que de costume?",19:"O quanto a saúde ou o lado emocional atrapalhou o seu contato com outras pessoas. “Ligeiramente” quer dizer um pouco.",21:"“Interferiu” quer dizer atrapalhou. “De maneira alguma” quer dizer nem um pouco.",22:"“Vigor” quer dizer energia.",31:"Nessas 4 semanas, em que parte do tempo a saúde ou o lado emocional atrapalhou os encontros com amigos e parentes?",32:"!Diga o quanto a frase é verdadeira ou falsa para você. “Definitivamente” quer dizer com certeza.",33:"!Diga o quanto a frase é verdadeira ou falsa para você. “Definitivamente” quer dizer com certeza.",34:"!Diga o quanto a frase é verdadeira ou falsa para você. “Definitivamente” quer dizer com certeza.",35:"!Diga o quanto a frase é verdadeira ou falsa para você. “Definitivamente” quer dizer com certeza."}
};

const LEGACY_INSTRUMENTS = {
 "odi": {
  "title": "Índice de Incapacidade de Oswestry (ODI)",
  "short": "ODI · coluna lombar",
  "about": "Sobre a parte de baixo das suas costas (lombar).",
  "type": "sections",
  "legacySchemaOnly": true
 },
 "ndi": {
  "title": "Índice de Incapacidade Cervical (NDI)",
  "short": "NDI · coluna cervical",
  "about": "Sobre o seu pescoço.",
  "type": "sections",
  "legacySchemaOnly": true
 },
 "tsk13": {
  "title": "Escala Tampa de Cinesiofobia (TSK-13)",
  "short": "TSK-13 · medo do movimento",
  "about": "Sobre o medo de se movimentar.",
  "type": "likert",
  "legacySchemaOnly": true
 },
 "quickdash": {
  "title": "QuickDASH (função do membro superior)",
  "short": "QuickDASH · membro superior",
  "about": "Sobre o seu braço, ombro ou mão.",
  "type": "likert",
  "legacySchemaOnly": true
 },
 "whodas": {
  "title": "WHODAS 2.0 (12 itens) — funcionalidade geral",
  "short": "WHODAS 2.0 · funcionalidade global",
  "about": "Sobre suas atividades do dia a dia, de forma geral.",
  "type": "likert",
  "legacySchemaOnly": true
 },
 "eva": {
  "title": "END — Escala Numérica de Dor (0 a 10)",
  "short": "END · dor em 4 condições",
  "about": "Sobre a intensidade da sua dor, numa escala de 0 a 10.",
  "type": "sliders",
  "items": [
   "Agora, em repouso (sem fazer esforço)",
   "No pior momento de dor do seu dia",
   "No melhor momento de dor do seu dia",
   "Fazendo um esforço parecido com o do seu trabalho (ex.: levantar peso, ficar em pé bastante tempo, movimentos repetidos)"
  ],
  "intro": "Agora vamos medir sua dor numa escala de 0 a 10, em momentos diferentes. 0 é sem dor nenhuma, 10 é a pior dor que você pode imaginar na vida."
 },
 "dn4": {
  "title": "DN4 — versão entrevista (dor neuropática)",
  "short": "DN4 · qualidade da dor",
  "about": "Sobre como é a sensação da sua dor.",
  "type": "yesno",
  "legacySchemaOnly": true
 },
 "fabq": {
  "title": "FABQ — subescala trabalho",
  "short": "FABQ-trabalho · medo-evitação",
  "about": "Sobre sua opinião sobre trabalho e dor.",
  "type": "likert",
  "legacySchemaOnly": true
 },
 "pcs": {
  "title": "PCS (Pain Catastrophizing Scale)",
  "short": "PCS · catastrofização da dor",
  "about": "Sobre os pensamentos que você tem quando sente dor.",
  "type": "likert",
  "legacySchemaOnly": true
 },
 "rmdq": {
  "title": "Roland-Morris (RMDQ)",
  "short": "RMDQ · incapacidade lombar leve-moderada",
  "about": "Sobre a parte de baixo das suas costas (lombar), em um jeito mais simples.",
  "type": "yesno",
  "legacySchemaOnly": true
 },
 "mjoa": {
  "title": "mJOA (mielopatia cervical)",
  "short": "mJOA · função motora, sensibilidade e esfíncter",
  "about": "Sobre força, sensibilidade e controle da urina, relacionados ao seu pescoço.",
  "type": "sections",
  "legacySchemaOnly": true
 },
 "psfs": {
  "title": "PSFS (Escala Funcional Específica do Paciente)",
  "short": "PSFS · atividades escolhidas pelo próprio paciente",
  "about": "Sobre atividades que você mesmo escolhe.",
  "type": "psfs",
  "items": [
   "Atividade 1 de 3 — pense em algo que você tem dificuldade de fazer hoje por causa do problema",
   "Atividade 2 de 3",
   "Atividade 3 de 3"
  ],
  "intro": "Agora pense em até 3 atividades do seu dia a dia que ficaram difíceis por causa do problema. Para cada uma, dê uma nota de 0 a 10: 0 é 'não consigo fazer de jeito nenhum', 10 é 'consigo fazer como fazia antes'."
 },
 "wiq": {
  "title": "WIQ (Walking Impairment Questionnaire)",
  "short": "WIQ · caminhada e claudicação",
  "about": "Sobre sua capacidade de caminhar e subir escadas.",
  "type": "likert",
  "legacySchemaOnly": true
 },
 "lefs": {
  "title": "LEFS (Lower Extremity Functional Scale)",
  "short": "LEFS · função de quadril, joelho e marcha",
  "about": "Sobre suas pernas (quadril, joelho, marcha).",
  "type": "likert",
  "legacySchemaOnly": true
 },
 "sfi": {
  "title": "SFI-10-Br (Spine Functional Index)",
  "short": "SFI-10 · coluna como unidade única",
  "about": "Sobre a sua coluna inteira (pescoço, meio e lombar juntos).",
  "type": "sections",
  "legacySchemaOnly": true
 },
 "nmq": {
  "title": "Questionário Nórdico de Sintomas Osteomusculares (QNSO/NMQ)",
  "short": "NMQ · mapa corporal de sintomas",
  "about": "Sobre dor em diferentes partes do corpo.",
  "type": "nmq",
  "items": [
   "Pescoço",
   "Ombros",
   "Região torácica (parte de cima das costas)",
   "Cotovelos",
   "Região lombar (parte de baixo das costas)",
   "Punhos e mãos",
   "Quadril e coxas",
   "Joelhos",
   "Tornozelos e pés"
  ],
  "intro": "Estas perguntas são sobre dor, desconforto ou dormência em diferentes partes do corpo — nos últimos 12 meses e nos últimos 7 dias."
 },
 "ict": {
  "title": "ICT (Índice de Capacidade para o Trabalho / WAI)",
  "short": "ICT-WAI · capacidade e prognóstico laboral",
  "about": "Sobre sua capacidade de trabalhar.",
  "type": "sections",
  "legacySchemaOnly": true
 },
 "fiqr": {
  "title": "FIQR (Fibromyalgia Impact Questionnaire — Revised)",
  "short": "FIQR · impacto global da fibromialgia",
  "about": "Sobre o impacto da fibromialgia na sua vida.",
  "type": "sections",
  "legacySchemaOnly": true
 },
 "wpi": {
  "title": "WPI (Widespread Pain Index — critério de fibromialgia)",
  "short": "WPI · mapa corporal de dor (ACR)",
  "about": "Sobre em quais partes do corpo você sente dor.",
  "type": "yesno",
  "legacySchemaOnly": true
 },
 "sss": {
  "title": "SSS (Symptom Severity Scale — companheira do WPI)",
  "short": "SSS · gravidade dos sintomas (ACR)",
  "about": "Sobre a gravidade de alguns sintomas (fadiga, sono, memória).",
  "type": "sections",
  "legacySchemaOnly": true
 },
 "hoos": {
  "title": "Questionário funcional descritivo de quadril (baseado em domínios do HOOS)",
  "short": "Quadril · versão reduzida, não é o HOOS oficial",
  "about": "Sobre o seu quadril.",
  "type": "likert",
  "legacySchemaOnly": true
 },
 "koos": {
  "title": "Questionário funcional descritivo de joelho (baseado em domínios do KOOS)",
  "short": "Joelho · versão reduzida, não é o KOOS oficial",
  "about": "Sobre o seu joelho.",
  "type": "likert",
  "legacySchemaOnly": true
 },
 "fss": {
  "title": "FSS (Fatigue Severity Scale)",
  "short": "FSS · gravidade da fadiga",
  "about": "Sobre o quanto o cansaço (fadiga) afeta você.",
  "type": "likert",
  "legacySchemaOnly": true
 },
 "psqi": {
  "title": "PSQI (Índice de Qualidade do Sono de Pittsburgh)",
  "short": "PSQI · qualidade do sono",
  "about": "Sobre a qualidade do seu sono.",
  "type": "sections",
  "legacySchemaOnly": true
 },
 "hit6": {
  "title": "HIT-6 (Headache Impact Test)",
  "short": "HIT-6 · impacto da dor de cabeça/enxaqueca",
  "about": "Sobre o impacto das suas dores de cabeça.",
  "type": "likert",
  "legacySchemaOnly": true
 },
 "fabqpa": {
  "title": "FABQ — subescala atividade física",
  "short": "FABQ-AF · medo-evitação de atividade física",
  "about": "Sobre sua opinião sobre atividade física e dor.",
  "type": "likert",
  "legacySchemaOnly": true
 },
 "comi": {
  "title": "COMI-Back (Core Outcome Measures Index)",
  "short": "COMI-Back · desfecho multidimensional de coluna",
  "about": "Sobre a sua coluna, de forma resumida.",
  "type": "sections",
  "legacySchemaOnly": true
 },
 "hads": {
  "title": "HADS (Hospital Anxiety and Depression Scale)",
  "short": "HADS · ansiedade e depressão",
  "about": "Sobre como você tem se sentido emocionalmente.",
  "type": "likert",
  "legacySchemaOnly": true
 },
 "csi": {
  "title": "CSI (Central Sensitization Inventory)",
  "short": "CSI · sensibilização central",
  "about": "Sobre sintomas físicos e emocionais diversos.",
  "type": "likert",
  "legacySchemaOnly": true
 },
 "orebro": {
  "title": "Örebro (versão curta) — risco de cronificação",
  "short": "Örebro-curto · prognóstico de retorno ao trabalho",
  "about": "Sobre sua dor e sua expectativa sobre o futuro.",
  "type": "sections",
  "legacySchemaOnly": true
 },
 "ess": {
  "title": "ESS (Epworth Sleepiness Scale)",
  "short": "ESS · sonolência diurna",
  "about": "Sobre a chance de você cochilar em situações do dia a dia.",
  "type": "likert",
  "legacySchemaOnly": true
 },
 "chalder": {
  "title": "Escala de Fadiga de Chalder",
  "short": "Chalder · fadiga física e mental",
  "about": "Sobre o seu cansaço, separando o físico do mental.",
  "type": "likert",
  "legacySchemaOnly": true
 },
 "sf36": {
  "title": "SF-36 (Medical Outcomes Study 36-Item Short Form)",
  "short": "SF-36 · qualidade de vida em 8 domínios",
  "about": "Sobre sua qualidade de vida em vários aspectos: corpo, emoções, dor, energia e saúde em geral.",
  "type": "sections",
  "legacySchemaOnly": true
 },
 "masq": {
  "title": "MASQ (Multiple Ability Self-Report Questionnaire)",
  "short": "MASQ · queixas cognitivas em 6 domínios",
  "about": "Sobre memória, atenção, linguagem e coordenação no seu dia a dia.",
  "type": "likert",
  "legacySchemaOnly": true
 }
};
/* Formulários atuais. Índices armazenados são zero-based; cada algoritmo faz
   sua própria recodificação. Nunca aplicar estes schemas a versões antigas. */
const CURRENT_VALIDATED_INSTRUMENTS = {};
const sum = a => a.reduce((s,v)=>s+v,0);
const metric = (name,value,max,direction,extra={}) => ({name,value,max,direction,...extra});
const numbers = max => Array.from({length:max+1},(_,i)=>String(i));
function register(key, q, meta){
 q.answerPolicy={allowNull:true,allowNA:false};
 q.short=q.title; q.about=q.about||q.title;
 CURRENT_VALIDATED_INSTRUMENTS[key]=q;
 INSTRUMENT_META[key]={status:'VALID_OFFICIAL',administrationBlocked:false,minAnswered:q.type==='sections'?q.data.length:q.items.length,version:meta.version,licenseStatus:meta.licenseStatus,note:meta.note||'',...meta};
}
register('sfi',{
 title:'SFI-10-Br — Spine Functional Index',type:'likert',
 intro:'Sua coluna pode dificultar a realização de algumas coisas que você normalmente faz. Pense em você nos últimos dias. POR CAUSA DA MINHA COLUNA:',
 items:['Eu evito tarefas pesadas (por ex. limpeza, levantar mais de 5 kg, jardinagem, etc.).','Eu tenho dor/problema quase o tempo todo.','Eu tenho dificuldade com tarefas domésticas ou familiares.','Eu durmo mal.','Eu preciso de ajuda com cuidados pessoais (por ex. com banho e higiene pessoal).','Minhas atividades diárias (trabalho, contato social) estão prejudicadas.','Eu preciso de ajuda ou sou mais lento(a) para me vestir.','Eu tenho dificuldade em ficar sentado(a).','Eu consigo ficar em pé apenas por pouco tempo.','Eu tenho dificuldades para me abaixar (por ex. para pegar um objeto no chão ou colocar as meias).'],
 opts:['NÃO','Parcialmente','SIM'],
 score:a=>({metrics:[metric('SFI-10-Br',100-sum(a)*5,100,'Maior = melhor função')],calculation:{raw:sum(a)/2,formula:'100 − (soma de 0 / 0,5 / 1 × 10)',denominator:10}})
},{version:'SFI-10-Br-Freitas-2024-v1',licenseStatus:'CC_BY_4_0',source:'https://doi.org/10.1186/s12891-024-07406-0',brazilSource:'https://doi.org/10.1186/s12891-024-07406-0',missing:'Coleta completa: 10/10. Não se imputa resposta; o artigo não estabelece regra de imputação.',note:'Freitas et al., 2024; suplemento dos autores. Transposição para telas individuais; redação e alternativas preservadas.'});

const FABQ_ALL=['Minha dor foi causada por atividade física','A atividade física faz minha dor piorar','A atividade física pode afetar minhas costas','Eu não deveria realizar atividades físicas que poderiam fazer a minha dor piorar','Eu não posso realizar atividades físicas que poderiam fazer minha dor piorar','Minha dor foi causada pelo meu trabalho ou por um acidente de trabalho','Meu trabalho agravou minha dor','Eu tenho uma reivindicação de pensão em virtude da minha dor','Meu trabalho é muito pesado para mim','Meu trabalho faz ou poderia fazer minha dor piorar','Meu trabalho pode prejudicar minhas costas','Eu não deveria realizar meu trabalho normal com minha dor atual','Eu não posso realizar meu trabalho normal com minha dor atual','Eu não posso realizar meu trabalho normal até que minha dor seja tratada','Eu não acho que estarei de volta ao trabalho normal dentro de três meses','Eu não acho que algum dia estarei apto para retornar ao meu trabalho'];
const fabqScore=a=>({metrics:[metric('FABQ atividade física',sum([1,2,3,4].map(i=>a[i])),24,'Maior = mais crenças de medo e evitação'),metric('FABQ trabalho',sum([5,6,8,9,10,11,14].map(i=>a[i])),42,'Maior = mais crenças de medo e evitação')],calculation:{physicalItems:[2,3,4,5],workItems:[6,7,9,10,11,12,15],excludedItems:[1,8,13,14,16]}});
register('fabq',{
 title:'FABQ-Brasil — atividade física e trabalho',type:'likert',items:FABQ_ALL,
 opts:['0 — Discordo completamente','1 — Discordo razoavelmente','2 — Discordo ligeiramente','3 — Não sei dizer','4 — Concordo ligeiramente','5 — Concordo razoavelmente','6 — Concordo completamente'],
 intro:'Nos itens 1 a 5, informe quanto as atividades físicas como fletir o tronco, levantar, caminhar ou dirigir afetam ou afetariam sua dor nas costas. Nos itens 6 a 16, informe quanto o seu trabalho normal afeta ou afetaria sua dor nas costas.',score:fabqScore
},{version:'FABQ-Brasil-Abreu-2008-16-v1',licenseStatus:'PUBLISHED_CC_BY_FORM',source:'https://doi.org/10.1016/0304-3959(93)90127-B',brazilSource:'https://doi.org/10.1590/S0102-311X2008000300015',missing:'Coleta completa dos 16 itens; não há imputação nesta implementação.',note:'Abreu et al., 2008, tabela 1. Sem total combinado e sem faixas de gravidade.'});

register('rmdq',{
 title:'RMDQ — Roland-Morris Brasil (24 itens)',type:'yesno',
 intro:'Pense em você hoje. Responda Sim apenas à frase que tiver certeza que descreve você hoje. Se a frase não descreve você, responda Não. A validação original brasileira utilizou entrevista; o profissional pode acompanhar a aplicação.',
 items:['Fico em casa a maior parte do tempo por causa de minhas costas.','Mudo de posição freqüentemente tentando deixar minhas costas confortáveis.','Ando mais devagar que o habitual por causa de minhas costas.','Por causa de minhas costas eu não estou fazendo nenhum dos meus trabalhos que geralmente faço em casa.','Por causa de minhas costas, eu uso o corrimão para subir escadas.','Por causa de minhas costas, eu me deito para descansar mais freqüentemente.','Por causa de minhas costas, eu tenho que me apoiar em alguma coisa para me levantar de uma cadeira normal.','Por causa de minhas costas, tento conseguir com que outras pessoas façam as coisas por mim.','Eu me visto mais lentamente que o habitual por causa de minhas costas.','Eu somente fico em pé por períodos curtos de tempo por causa de minhas costas.','Por causa de minhas costas evito me abaixar ou me ajoelhar.','Encontro dificuldades em me levantar de uma cadeira por causa de minhas costas.','As minhas costas doem quase que o tempo todo.','Tenho dificuldade em me virar na cama por causa das minhas costas.','Meu apetite não é muito bom por causa das dores em minhas costas.','Tenho problemas para colocar minhas meias (ou meia calça) por causa das dores em minhas costas.','Caminho apenas curtas distâncias por causa de minhas dores nas costas.','Não durmo tão bem por causa de minhas costas.','Por causa de minhas dores nas costas, eu me visto com ajuda de outras pessoas.','Fico sentado a maior parte do dia por causa de minhas costas.','Evito trabalhos pesados em casa por causa de minhas costas.','Por causa das dores em minhas costas, fico mais irritado e mal humorado com as pessoas do que o habitual.','Por causa de minhas costas, eu subo escadas mais vagarosamente do que o habitual.','Fico na cama a maior parte do tempo por causa de minhas costas.'],
 score:a=>({metrics:[metric('RMDQ',sum(a),24,'Maior = maior limitação relacionada às costas')],calculation:{positiveAnswers:sum(a),denominator:24}})
},{version:'RMDQ-Brasil-Nusbaum-2001-24-v1',licenseStatus:'PUBLIC_DOMAIN',source:'https://www.sralab.org/rehabilitation-measures/roland-morris-disability-questionnaire',brazilSource:'https://doi.org/10.1590/S0100-879X2001000200007',missing:'Exige 24 respostas explícitas; campo vazio não é Não.',note:'Redação do apêndice de Nusbaum et al. Preservada sem extrapolar para incapacidade laboral.'});

register('eva',{
 title:'END — Escala Numérica de Dor (4 situações)',type:'sliders',
 items:['Agora, em repouso (sem fazer esforço)','No pior momento de dor do seu dia','No melhor momento de dor do seu dia','Fazendo um esforço parecido com o do seu trabalho (ex.: levantar peso, ficar em pé bastante tempo, movimentos repetidos)'],
 intro:'Dê uma nota de 0 a 10 para a sua dor em cada situação: 0 = nenhuma dor; 10 = a pior dor imaginável.',
 score:a=>({metrics:[metric('END — repouso',a[0],10,'Maior = maior intensidade da dor'),metric('END — pior momento do dia',a[1],10,'Maior = maior intensidade da dor'),metric('END — melhor momento do dia',a[2],10,'Maior = maior intensidade da dor'),metric('END — esforço semelhante ao trabalho',a[3],10,'Maior = maior intensidade da dor')],calculation:{denominator:10,formula:'Cada situação é uma END independente; não há soma nem média.'},interpretation:'Escala numérica sem faixas universais de gravidade. Cada nota descreve a intensidade autorreferida naquela situação.'})
},{version:'END-0-10-4-situacoes-v2',licenseStatus:'GENERIC_NUMERIC_RATING',source:'https://doi.org/10.1016/j.jpain.2004.10.004',brazilSource:'https://pubmed.ncbi.nlm.nih.gov/18923324/',missing:'Exige as 4 respostas.',note:'Escala numérica de dor de uso livre, aplicada em quatro contextos (repouso, pior e melhor momento do dia, esforço semelhante ao trabalho). Sem faixas universais de gravidade.'});

register('psfs',{
 title:'PSFS — Escala Funcional Específica do Paciente',type:'psfs',items:['Atividade 1','Atividade 2','Atividade 3'],intro:'Identifique três atividades importantes que você não consegue fazer ou tem dificuldade para fazer em consequência do seu problema. Avalie sua capacidade atual: 0 = incapaz de realizar; 10 = capaz de realizar no mesmo nível de antes da lesão ou problema. ATENÇÃO: aqui, quanto MAIOR a nota, MELHOR.',
 score:a=>({metrics:[...a.map((v,i)=>metric('Atividade '+(i+1)+' — '+v.activity,v.score,10,'Maior = melhor função')),metric('PSFS — média',sum(a.map(v=>v.score))/3,10,'Maior = melhor função')],calculation:{sum:sum(a.map(v=>v.score)),denominator:3}})
},{version:'PSFS-BR-Costa-2008-three-activities-v1',licenseStatus:'CLINICAL_USE_ATTRIBUTION',source:'https://doi.org/10.3138/ptc.47.4.258',brazilSource:'https://pubmed.ncbi.nlm.nih.gov/18923324/',missing:'Três atividades nomeadas e pontuadas; sem imputação nem exclusão silenciosa de atividade.',note:'Stratford et al.; adaptação brasileira Costa et al., 2008. A seleção de atividades deve corresponder ao problema avaliado.'});

const FSQ_REGIONS=['Lado esquerdo da mandíbula (queixo)','Ombro esquerdo','Braço esquerdo (entre o ombro e o cotovelo esquerdo)','Antebraço esquerdo (entre o cotovelo e a mão esquerda)','Lado direito da mandíbula (queixo)','Ombro direito','Braço direito (entre o ombro e o cotovelo direito)','Antebraço direito (entre o cotovelo e a mão direita)','Quadril esquerdo','Coxa esquerda','Parte inferior da perna esquerda (entre o joelho e o pé esquerdo)','Quadril direito','Coxa direita','Parte inferior da perna direita (entre o joelho e o pé direito)','Pescoço','Parte superior das costas','Parte inferior das costas','Peito (tórax)','Abdome'];
const FSQ_SEVERITY=['Não senti','Sintoma leve ou suave, senti de vez em quando','Sintoma médio, senti frequentemente','Sintoma forte, senti continuamente, atrapalhando a rotina'];
register('wpi',{
 title:'FSQ-Brazil 2016 — WPI + SSS',type:'sections',intro:'Questionário de Pesquisa em Fibromialgia — FSQ-Brazil. Informe dor ou desconforto nos últimos 7 dias. As perguntas de sintomas indicam suas próprias janelas de tempo. Este questionário não estabelece diagnóstico automaticamente.',
 data:[...FSQ_REGIONS.map(t=>['Nos últimos 7 dias, teve dor ou desconforto: '+t+'?',['Não','Sim']]),
 ['Nos últimos 7 DIAS, você sentiu FADIGA OU CANSAÇO?',FSQ_SEVERITY],
 ['Nos últimos 7 DIAS, você teve um SONO NÃO REPARADOR, ACORDOU CANSADO, como se não tivesse dormido o suficiente?',FSQ_SEVERITY],
 ['Nos últimos 7 DIAS, você sentiu DIFICULDADE DE RACIOCÍNIO OU DE MEMÓRIA?',FSQ_SEVERITY],
 ...['Dor de cabeça','Dor ou cólicas em abdome inferior (abaixo do umbigo)','Depressão / tristeza'].map(t=>['Durante os últimos 6 MESES, você sentiu: '+t+'?',['Não','Sim']]),
 ['Considerando todas as perguntas deste questionário, em geral, os sintomas que você sentiu estiveram frequentemente presentes por pelo menos 3 MESES?',['Não','Sim']]],
 score:a=>{
  const wpi=sum(a.slice(0,19)),sss=sum(a.slice(19,25));
  const regions=[[1,2,3],[5,6,7],[8,9,10],[11,12,13],[14,15,16]].filter(g=>g.some(i=>a[i]===1)).length;
  const thresholds=(wpi>=7&&sss>=5)||(wpi>=4&&wpi<=6&&sss>=9),duration=a[25]===1;
  return {metrics:[metric('WPI',wpi,19,'Maior = mais locais de dor'),metric('SSS',sss,12,'Maior = maior gravidade dos sintomas')],interpretation:(thresholds&&regions>=4&&duration?'Critérios numéricos e condições autorreferidas de 2016 atendidos.':'Critérios numéricos e condições autorreferidas de 2016 não atendidos.')+' Não estabelece diagnóstico de fibromialgia automaticamente.',calculation:{generalizedRegions:regions,requiredRegions:4,durationAtLeast3Months:duration,thresholdsMet:thresholds,criteriaYear:2016}};
 }
},{version:'FSQ-Brazil-Daltrozo-2020-ACR2016-v1',licenseStatus:'CC_BY_4_0',source:'https://doi.org/10.1016/j.semarthrit.2016.08.012',brazilSource:'https://doi.org/10.1186/s42358-020-00139-3',missing:'Exige todos os 26 campos. WPI e SSS pertencem à mesma aplicação; nunca combinar registros separados.',note:'Daltrozo, Paupitz e Neves, 2020, figura 1. Mandíbula, tórax e abdome contam no WPI, mas não na distribuição generalizada.'});

register('lefs',{
 title:'LEFS — versão brasileira de Metsavaht (2012)',type:'likert',
 intro:'Estamos interessados em saber se você está tendo alguma dificuldade com as atividades listadas abaixo devido ao seu problema nos membros inferiores para o qual você está procurando tratamento. Hoje, você tem ou teria alguma dificuldade para:',
 items:['Qualquer uma de suas atividades usuais no trabalho, em casa ou na escola.','Seus passatempos habituais, atividades recreativas ou esportivas.','Ultrapassar um obstáculo de 50cm de altura, como entrar ou sair de uma banheira.','Caminhar do quarto à sala.','Colocar o sapato ou as meias.','Ficar agachado (de cócoras).','Levantar um objeto, como uma sacola de compras do chão.','Realizar atividades domiciliares leves.','Realizar atividades domiciliares pesadas.','Entrar ou sair do carro.','Caminhar dois quarteirões.','Caminhar 1 kilômetro.','Subir ou descer 10 degraus (1 lance de escada).','Ficar em pé durante 1 hora.','Ficar sentado durante 1 hora.','Correr em terreno plano.','Correr em terreno acidentado (irregular).','Fazer mudanças bruscas de direção enquanto corre rapidamente.','Dar pulinhos.','Rolar para mudar de lado na cama.'],
 opts:['Extremamente difícil ou incapaz de realizar a atividade','Bastante dificuldade','Dificuldade moderada','Um pouco de dificuldade','Sem dificuldade'],
 score:a=>({metrics:[metric('LEFS',sum(a),80,'Maior pontuação = melhor função')],calculation:{sum:sum(a),denominator:80}})
},{version:'LEFS-BR-Metsavaht-2012-20-v1',licenseStatus:'FREE_CLINICAL_USE',source:'https://www.sralab.org/rehabilitation-measures/lower-extremity-functional-scale',brazilSource:'https://doi.org/10.2519/jospt.2012.4101',missing:'Coleta completa de 20 itens; sem transformar ausência em zero ou normalizar total incompleto.',note:'© Paul Stratford e Jill Binkley. Tradução Metsavaht et al. Uso clínico; não constitui licença de revenda do instrumento.'});

const RAND_FREQ=['Todo o tempo','A maior parte do tempo','Uma boa parte do tempo','Alguma parte do tempo','Uma pequena parte do tempo','Nunca'];
const RAND_TRUE=['Definitivamente verdadeiro','A maioria das vezes verdadeiro','Não sei','A maioria das vezes falso','Definitivamente falso'];
const RAND_PHYS='Durante as últimas 4 semanas, como consequência de sua saúde física: ';
const RAND_EMO='Durante as últimas 4 semanas, como consequência de algum problema emocional (como sentir-se deprimido ou ansioso): ';
const RAND_GROUPS={
 'Capacidade funcional':[3,4,5,6,7,8,9,10,11,12],
 'Limitações por aspectos físicos':[13,14,15,16],
 'Limitações por aspectos emocionais':[17,18,19],
 'Energia/fadiga':[23,27,29,31],
 'Bem-estar emocional':[24,25,26,28,30],
 'Aspectos sociais':[20,32],
 'Dor':[21,22],
 'Saúde geral':[1,33,34,35,36]
};
const RAND_MAPS=Array.from({length:36},(_,i)=>{
 const n=i+1;
 if([1,2,20,22,34,36].includes(n)) return [100,75,50,25,0];
 if(n>=3&&n<=12) return [0,50,100];
 if(n>=13&&n<=19) return [0,100];
 if([21,23,26,27,30].includes(n)) return [100,80,60,40,20,0];
 if([24,25,28,29,31].includes(n)) return [0,20,40,60,80,100];
 return [0,25,50,75,100];
});
register('sf36',{
 title:'RAND 36-Item Health Survey 1.0 — português brasileiro',type:'sections',
 intro:'Esta pesquisa questiona você sobre sua saúde. Responda cada questão. Observe o período indicado em cada pergunta. Desenvolvido na RAND como parte do Medical Outcomes Study. Itens da tradução brasileira de Ciconelli; algoritmo RAND 1.0, validado no Brasil por Lins-Kusterer et al. (2022). Apresentação eletrônica em telas individuais.',
 data:[
 ['Em geral, você diria que sua saúde é:',['Excelente','Muito boa','Boa','Ruim','Muito ruim']],
 ['Comparada a um ano atrás, como você classificaria sua saúde em geral, agora?',['Muito melhor agora do que há um ano atrás','Um pouco melhor agora do que há um ano atrás','Quase a mesma de um ano atrás','Um pouco pior agora do que há um ano atrás','Muito pior agora do que há um ano atrás']],
 ...['Atividades vigorosas, que exigem muito esforço, tais como correr, levantar objetos pesados, participar em esportes árduos','Atividades moderadas, tais como mover uma mesa, passar aspirador de pó, jogar bola, varrer a casa','Levantar ou carregar mantimentos','Subir vários lances de escada','Subir um lance de escada','Curvar-se, ajoelhar-se ou dobrar-se','Andar mais de 1 quilômetro','Andar vários quarteirões','Andar um quarteirão','Tomar banho ou vestir-se'].map(t=>['Atualmente, durante um dia comum, devido a sua saúde, você tem dificuldade para: '+t+'?',['Sim. Dificulta muito','Sim. Dificulta um pouco','Não. Não dificulta de modo algum']]),
 ...['Você diminuiu a quantidade de tempo que se dedicava ao seu trabalho ou a outras atividades?','Realizou menos tarefas do que você gostaria?','Esteve limitado no seu tipo de trabalho ou em outras atividades?','Teve dificuldade de fazer seu trabalho ou outras atividades (p.ex.: necessitou de um esforço extra)?'].map(t=>[RAND_PHYS+t,['Sim','Não']]),
 ...['Você diminuiu a quantidade de tempo que se dedicava ao seu trabalho ou a outras atividades?','Realizou menos tarefas do que você gostaria?','Não trabalhou ou não fez qualquer das atividades com tanto cuidado como geralmente faz?'].map(t=>[RAND_EMO+t,['Sim','Não']]),
 ['Durante as últimas 4 semanas, de que maneira sua saúde física ou problemas emocionais interferiram nas suas atividades sociais normais, em relação a família, vizinhos, amigos ou em grupo?',['De forma nenhuma','Ligeiramente','Moderadamente','Bastante','Extremamente']],
 ['Quanta dor no corpo você teve durante as últimas 4 semanas?',['Nenhuma','Muito leve','Leve','Moderada','Grave','Muito grave']],
 ['Durante as últimas 4 semanas, quanto a dor interferiu com o seu trabalho normal (incluindo tanto o trabalho fora de casa e dentro de casa)?',['De maneira alguma','Um pouco','Moderadamente','Bastante','Extremamente']],
 ...['cheio de vigor, cheio de vontade, cheio de força','uma pessoa muito nervosa','tão deprimido que nada pode animá-lo','calmo ou tranquilo','com muita energia','desanimado e abatido','esgotado','uma pessoa feliz','cansado'].map(t=>['Durante as últimas 4 semanas, quanto tempo você tem se sentido '+t+'?',RAND_FREQ]),
 ['Durante as últimas 4 semanas, quanto do seu tempo a sua saúde física ou problemas emocionais interferiram com as suas atividades sociais (como visitar amigos, parentes, etc.)?',['Todo o tempo','A maior parte do tempo','Alguma parte do tempo','Uma pequena parte do tempo','Nenhuma parte do tempo']],
 ...['Eu costumo adoecer um pouco mais facilmente que as outras pessoas','Eu sou tão saudável quanto qualquer pessoa que eu conheço','Eu acho que a minha saúde vai piorar','Minha saúde é excelente'].map(t=>['O quanto verdadeiro ou falso é: '+t+'?',RAND_TRUE])],
 complete:a=>Object.values(RAND_GROUPS).every(g=>g.some(n=>Number.isInteger(a[n-1]))),
 score:a=>{
  const recoded=a.map((v,i)=>Number.isInteger(v)?RAND_MAPS[i][v]:null);
  const domainCounts={};
  const metrics=Object.entries(RAND_GROUPS).map(([name,indices])=>{const values=indices.map(n=>recoded[n-1]).filter(v=>v!==null);domainCounts[name]={answered:values.length,total:indices.length};return metric(name,sum(values)/values.length,100,'Maior = melhor estado de saúde',{answered:values.length,items:indices.length});});
  return {metrics,calculation:{method:'RAND 1.0: recodificação item a item e média dos itens respondidos em cada domínio',recoded,domainCounts,healthChangeItem2:recoded[1],noGlobalScore:true},interpretation:'O item 2 descreve mudança de saúde e não integra os oito domínios. Não há score global RAND-36 nesta aplicação.'};
 }
},{version:'RAND36-1.0-BR-Ciconelli-LinsKusterer2022-v1',licenseStatus:'RAND_PERMISSION_NO_WRITTEN_LICENSE',minAnswered:8,source:'https://www.rand.org/health/surveys/mos/36-item-short-form/scoring.html',brazilSource:'https://doi.org/10.1590/S0004-2803.202202000-36',missing:'Média dos itens disponíveis por domínio, conforme RAND; exige ao menos um em cada domínio para liberar este relatório. Exibe n/total; nenhuma imputação. Item 2 não entra nos domínios.',note:'RAND Medical Outcomes Study; termos: https://www.rand.org/health/surveys/mos/36-item-short-form/terms.html. A apresentação em telas é uma transposição eletrônica; os testes computacionais não constituem nova validação psicométrica.'});
CURRENT_VALIDATED_INSTRUMENTS.sf36.answerPolicy.allowNA=true;

const WAI_DISEASES=['Lesão nas costas','Lesão nos braços/mãos','Lesão nas pernas/pés','Lesão em outras partes do corpo','Doença da parte superior das costas ou região do pescoço, com dores frequentes','Doença da parte inferior das costas com dores frequentes','Dor nas costas que se irradia para a perna (ciática)','Doença musculoesquelética afetando os membros (braços e pernas) com dores frequentes','Artrite reumatoide','Outra doença musculoesquelética','Hipertensão arterial (pressão alta)','Doença coronariana, dor no peito durante exercício (angina pectoris)','Infarto do miocárdio, trombose coronariana','Insuficiência cardíaca','Outra doença cardiovascular','Infecções repetidas do trato respiratório (incluindo amigdalite, sinusite aguda, bronquite aguda)','Bronquite crônica','Sinusite crônica','Asma','Enfisema','Tuberculose pulmonar','Outra doença respiratória','Distúrbio emocional severo (ex.: depressão severa)','Distúrbio emocional leve (ex.: depressão leve, tensão, ansiedade, insônia)','Problema ou diminuição da audição','Doença ou lesão da visão (não assinale se apenas usa óculos ou lentes de contato de grau)','Doença neurológica (AVC ou derrame, neuralgia, enxaqueca, epilepsia)','Outra doença neurológica ou dos órgãos dos sentidos','Pedras ou doença da vesícula biliar','Doença do pâncreas ou do fígado','Úlcera gástrica ou duodenal','Gastrite ou irritação duodenal','Colite ou irritação do cólon','Outra doença digestiva','Infecção das vias urinárias','Doença dos rins','Doença nos genitais e aparelho reprodutor (p. ex.: problema nas trompas ou na próstata)','Outra doença geniturinária','Alergia, eczema','Outra erupção','Outra doença da pele','Tumor benigno','Tumor maligno (câncer)','Obesidade','Diabetes','Bócio ou outra doença da tireoide','Outra doença endócrina ou metabólica','Anemia','Outra doença do sangue','Defeito de nascimento','Outro problema ou doença'];
const WAI_DETAILS=[3,9,14,21,27,33,37,39,40,42,46,48,50];
const WAI_IMPAIR=['Não há impedimento / Eu não tenho doenças','Eu sou capaz de fazer meu trabalho, mas ele me causa alguns sintomas','Algumas vezes preciso diminuir meu ritmo de trabalho ou mudar meus métodos de trabalho','Frequentemente preciso diminuir meu ritmo de trabalho ou mudar meus métodos de trabalho','Por causa de minha doença sinto-me capaz de trabalhar apenas em tempo parcial','Em minha opinião estou totalmente incapacitado para trabalhar'];
register('ict',{
 title:'ICT / WAI — Índice de Capacidade para o Trabalho',type:'sections',special:{4:'diseases',5:'multi'},
 intro:'Responda sobre seu trabalho atual e sua saúde. A lista de doenças distingue sua opinião de diagnóstico médico. O índice é uma medida de capacidade autorreferida; não determina aptidão ou incapacidade laboral pericial automaticamente.',
 data:[
 ['Seu trabalho exige principalmente:',['Esforço mental','Esforço físico','Esforços físico e mental']],
 ['Suponha que a sua melhor capacidade para o trabalho tem um valor igual a 10 pontos. Numa escala de zero a dez, quantos pontos você daria para a sua capacidade de trabalho atual?',numbers(10)],
 ['Como você classificaria sua capacidade atual para o trabalho em relação às exigências físicas do seu trabalho? (Por exemplo, fazer esforço físico com partes do corpo).',['Muito baixa','Baixa','Moderada','Boa','Muito boa']],
 ['Como você classificaria sua capacidade atual para o trabalho em relação às exigências mentais do seu trabalho? (Por exemplo, interpretar fatos, resolver problemas, decidir a melhor forma de fazer).',['Muito baixa','Baixa','Moderada','Boa','Muito boa']],
 ['Em sua opinião quais das lesões por acidentes ou doenças citadas abaixo você possui ATUALMENTE? Marque também aquelas que foram confirmadas pelo médico.',[]],
 ['Sua lesão ou doença é um impedimento para seu trabalho atual? Você pode marcar mais de uma resposta.',WAI_IMPAIR],
 ['Quantos DIAS INTEIROS você esteve fora do trabalho devido a problema de saúde, consulta médica ou para fazer exame durante os últimos 12 meses?',['Nenhum','Até 9 dias','De 10 a 24 dias','De 25 a 99 dias','100 a 365 dias']],
 ['Considerando sua saúde, você acha que será capaz de DAQUI A 2 ANOS fazer seu trabalho atual?',['É improvável','Não estou muito certo','Bastante provável']],
 ['Você tem conseguido apreciar (se sentir satisfeito com) suas atividades diárias?',['Nunca','Raramente','Às vezes','Quase sempre','Sempre']],
 ['Você tem se sentido ativo e alerta?',['Nunca','Raramente','Às vezes','Quase sempre','Sempre']],
 ['Você tem se sentido cheio de esperança para o futuro?',['Nunca','Raramente','Às vezes','Quase sempre','Continuamente']]],
 validateItem(i,v){
  if(i===4) return !!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')==='details,entries'&&Array.isArray(v.entries)&&v.entries.length===51&&v.entries.every(n=>n===null||Number.isInteger(n)&&n>=0&&n<=3)&&!!v.details&&typeof v.details==='object'&&!Array.isArray(v.details)&&Object.entries(v.details).every(([k,t])=>WAI_DETAILS.includes(Number(k))&&String(Number(k))===k&&typeof t==='string'&&t.length<=1000);
  if(i===5) return Array.isArray(v)&&new Set(v).size===v.length&&v.every(n=>Number.isInteger(n)&&n>=0&&n<6);
  return Number.isInteger(v)&&v>=0&&v<this.data[i][1].length;
 },
 isItemComplete(i,v){
  if(v===null||v===undefined) return false;
  if(i===4) return v.entries.every(Number.isInteger)&&WAI_DETAILS.every(n=>v.entries[n]===0||!!v.details[n]?.trim());
  if(i===5) return v.length>0;
  return Number.isInteger(v);
 },
 complete(a){return a.every((v,i)=>this.isItemComplete(i,v));},
 score:a=>{
  const p=a[2]+1,m=a[3]+1,demands=a[0]===0?p*.5+m*1.5:a[0]===1?p*1.5+m*.5:p+m;
  const diseases=a[4].entries.filter(v=>v>=2).length, diseasePoints=[7,5,4,3,2,1][Math.min(5,diseases)];
  const impairment=6-Math.max(...a[5]),mental=sum(a.slice(8)),resources=mental<=3?1:mental<=6?2:mental<=9?3:4;
  const beforeRounding=a[1]+demands+diseasePoints+impairment+(5-a[6])+[1,4,7][a[7]]+resources,raw=Math.round(beforeRounding);
  return {metrics:[metric('ICT/WAI',raw,49,'Maior = melhor capacidade autorreferida para o trabalho')],calculation:{current:a[1],demands,diagnosedDiseases:diseases,diseasePoints,impairment,sickLeave:5-a[6],prognosis:[1,4,7][a[7]],mentalSum:mental,resources,beforeRounding,rounding:'Meio ponto arredondado para o inteiro superior'},interpretation:'Categoria histórica do ICT: '+(raw<=27?'baixa':raw<=36?'moderada':raw<=43?'boa':'ótima')+'. Não equivale a conclusão pericial de aptidão ou incapacidade.'};
 }
},{version:'ICT-BR-Tuomi-51diseases-WAI1998-v1',licenseStatus:'FIOH_OWN_OPERATIONS_PERMITTED',source:'https://www.ttl.fi/en/themes/well-being-at-work-and-work-ability/tyokyky/using-the-work-ability-index-wai',brazilSource:'https://doi.org/10.1590/S0034-89102009005000017',missing:'Exige todos os componentes, 51 marcações da lista e descrição das opções abertas assinaladas. Sem imputação.',note:'Tuomi et al.; versão brasileira reproduzida no anexo A de Castro (UFPE, 2017). Algoritmo do manual WAI 1998; só conta diagnósticos médicos. Uso próprio autorizado pelo FIOH; o método não pode ser vendido como tal.'});

register('csi',{
 title:'BP-CSI — Inventário de Sensibilização Central, parte A',type:'likert',
 intro:'Os sintomas avaliados por este questionário se referem a sua presença diária ou na maioria dos dias dos últimos três meses. Selecione a melhor resposta para cada questão. Parte A: 25 itens; a parte B de diagnósticos não integra esta aplicação nem o escore.',
 items:['Sinto-me cansado(a) ao acordar pela manhã.','Sinto que minha musculatura está enrijecida e dolorida.','Tenho crises de ansiedade.','Costumo apertar (ranger) os dentes.','Tenho diarreia e/ou prisão de ventre.','Preciso de ajuda para fazer as tarefas diárias.','Sou sensível à luminosidade excessiva.','Canso-me facilmente ao realizar atividades diárias que exigem algum esforço físico.','Sinto dor em todo o corpo.','Tenho dores de cabeça.','Sinto desconforto e/ou ardência ao urinar.','Durmo mal.','Tenho dificuldade para me concentrar.','Tenho problemas de pele como ressecamento, coceira e vermelhidão.','O estresse piora meus sintomas.','Me sinto triste ou deprimido(a).','Tenho pouca energia.','Tenho tensão muscular no pescoço e nos ombros.','Tenho dor no queixo.','Fico enjoado(a) e tonto(a) com cheiros como o de perfumes.','Preciso urinar frequentemente.','Quando vou dormir à noite sinto minhas pernas inquietas e desconfortáveis.','Tenho dificuldade para me lembrar das coisas.','Sofri trauma emocional na infância.','Tenho dor na região pélvica.'],
 opts:['Nunca','Raramente','Às vezes','Frequentemente','Sempre'],
 score:a=>({metrics:[metric('BP-CSI — parte A',sum(a),100,'Maior = maior carga de sintomas autorreferidos')],calculation:{sum:sum(a),denominator:100},interpretation:'O escore não estabelece mecanismo de dor nem diagnóstico de sensibilização central isoladamente.'})
},{version:'BP-CSI-Caumo2017-PartA25-v1',licenseStatus:'AUTHOR_DISTRIBUTED_FORM',source:'https://frius.com/questionnaires/',brazilSource:'https://doi.org/10.2147/JPR.S131479',missing:'25/25; sem imputação.',note:'Formulário brasileiro disponibilizado pelo grupo desenvolvedor FRIUS; Caumo et al., UFRGS/HCPA. Sem reprodução da parte B ou classificação diagnóstica automática.'});

register('spadi',{
 title:'SPADI-Brasil — Índice de Dor e Incapacidade do Ombro',type:'likert',
 about:'Sobre dor e dificuldade no ombro afetado, na semana passada.',
 intro:'Pense apenas na SEMANA PASSADA e no seu braço/ombro afetado. Dê uma nota de 0 a 10 para cada pergunta. Use "não se aplica" somente se a atividade não faz parte da sua rotina; se você só não fez por acaso, estime a nota que daria.',
 items:['Qual a intensidade da sua dor quando foi a pior na semana passada?','Durante a semana passada, qual a gravidade da sua dor quando se deitou em cima do braço afetado?','Durante a semana passada, qual a gravidade da sua dor quando tentou pegar algo em uma prateleira alta com o braço afetado?','Durante a semana passada, qual a gravidade da sua dor quando tentou tocar a parte de trás do pescoço com o braço afetado?','Durante a semana passada, qual a gravidade da sua dor quando tentou empurrar algo com o braço afetado?','Durante a semana passada, qual o grau de dificuldade que você teve para lavar seu cabelo com o braço afetado?','Durante a semana passada, qual o grau de dificuldade que você teve para lavar suas costas com o braço afetado?','Durante a semana passada, qual o grau de dificuldade que você teve para vestir uma camiseta ou blusa pela cabeça?','Durante a semana passada, qual o grau de dificuldade que você teve para vestir uma camisa que abotoa na frente?','Durante a semana passada, qual o grau de dificuldade que você teve para vestir suas calças?','Durante a semana passada, qual o grau de dificuldade que você teve para colocar algo em uma prateleira alta com o braço afetado?','Durante a semana passada, qual o grau de dificuldade que você teve para carregar um objeto pesado de 5kg (saco grande de arroz) com o braço afetado?','Durante a semana passada, qual o grau de dificuldade que você teve para retirar algo de seu bolso de trás com o braço afetado?'],
 optsPerItem:[...Array(5).fill(['0 — Sem dor','1','2','3','4','5','6','7','8','9','10 — Pior dor imaginável']),...Array(8).fill(['0 — Sem dificuldade','1','2','3','4','5','6','7','8','9','10 — Não conseguiu fazer'])],
 complete:a=>a.every(v=>Number.isInteger(v)||v==='NA')&&a.slice(0,5).some(Number.isInteger)&&a.slice(5).some(Number.isInteger),
 score:a=>{
  const part=(arr)=>{const v=arr.filter(Number.isInteger);return {sum:sum(v),max:v.length*10,na:arr.length-v.length};};
  const d=part(a.slice(0,5)),i=part(a.slice(5)),t=part(a);
  const pct=x=>x.sum/x.max*100;
  return {metrics:[metric('SPADI — dor',pct(d),100,'Maior = pior (0–100%)',{answered:5-d.na,items:5}),metric('SPADI — incapacidade',pct(i),100,'Maior = pior (0–100%)',{answered:8-i.na,items:8}),metric('SPADI — total',pct(t),100,'Maior = pior (0–100%)',{answered:13-t.na,items:13})],
   calculation:{painSum:d.sum,painMax:d.max,disabilitySum:i.sum,disabilityMax:i.max,totalSum:t.sum,totalMax:t.max,formula:'Soma dos itens ÷ pontuação máxima possível × 100, em cada escala e no total; itens "não se aplica" saem do máximo possível (instrução da versão brasileira).'},
   interpretation:'Sem faixas oficiais de gravidade. Os autores da versão brasileira desaconselham interpretar itens isolados; usar as escalas e o total.'};}
},{version:'SPADI-Brasil-Martins2010-v1',licenseStatus:'CC_BY_NC_ARTICLE',source:'https://doi.org/10.1016/0739-4117(91)90019-S',brazilSource:'https://doi.org/10.1590/S1413-35552010000600012',missing:'Todos os 13 itens com nota ou "não se aplica"; cada escala precisa de pelo menos um item com nota.',minAnswered:0,note:'Itens exatos da versão brasileira (Martins et al., 2010, Rev Bras Fisioter, artigo aberto CC BY-NC). A licença CC BY-NC permite reprodução com atribuição e sem finalidade comercial. Os autores validaram a aplicação por entrevista; no autopreenchimento, a instrução sobre "semana passada" e "não se aplica" foi reforçada.'});
CURRENT_VALIDATED_INSTRUMENTS.spadi.answerPolicy.allowNA=true;

register('whodas',{
 title:'WHODAS 2.0 — versão de 12 itens, auto-administrada',type:'likert',
 about:'Sobre dificuldades nas suas atividades por causa da sua saúde, nos últimos 30 dias.',
 intro:'Este questionário pergunta sobre dificuldades decorrentes de condições de saúde. Condições de saúde incluem doenças ou enfermidades, outros problemas de saúde de curta ou longa duração, lesões, problemas mentais ou emocionais, e problemas com álcool ou drogas. Pense nos últimos 30 dias e responda as questões, pensando sobre quanta dificuldade você tem nas atividades a seguir. Para cada questão, por favor, marque uma resposta.',
 items:['Nos últimos 30 dias, quanta dificuldade você teve em: ficar em pé por longos períodos como 30 minutos?','Nos últimos 30 dias, quanta dificuldade você teve em: cuidar das suas responsabilidades domésticas?','Nos últimos 30 dias, quanta dificuldade você teve em: aprender uma nova tarefa, por exemplo, como chegar a um lugar desconhecido?','Nos últimos 30 dias, quanta dificuldade você teve ao participar em atividades comunitárias (por exemplo, festividades, atividades religiosas ou outra atividade) do mesmo modo que qualquer outra pessoa?','Nos últimos 30 dias, quanto você tem sido emocionalmente afetado por seus problemas de saúde?','Nos últimos 30 dias, quanta dificuldade você teve em: concentrar-se para fazer alguma coisa durante dez minutos?','Nos últimos 30 dias, quanta dificuldade você teve em: andar por longas distâncias como por 1 quilômetro?','Nos últimos 30 dias, quanta dificuldade você teve em: lavar seu corpo inteiro?','Nos últimos 30 dias, quanta dificuldade você teve em: vestir-se?','Nos últimos 30 dias, quanta dificuldade você teve em: lidar com pessoas que você não conhece?','Nos últimos 30 dias, quanta dificuldade você teve em: manter uma amizade?','Nos últimos 30 dias, quanta dificuldade você teve em: seu dia-a-dia no trabalho?'],
 opts:['Nenhuma','Leve','Moderada','Grave','Extrema ou não consegue fazer'],
 complete:a=>a.filter(v=>v===null).length<=1,
 score:a=>{
  const answered=a.filter(Number.isInteger).map(v=>v+1);
  const missing=a.length-answered.length;
  const mean=answered.reduce((s,v)=>s+v,0)/answered.length;
  const total=answered.reduce((s,v)=>s+v,0)+(missing?mean:0);
  return {metrics:[metric('WHODAS 2.0 (12 itens) — pontuação simples',total,60,'Maior = maior dificuldade (mínimo 12)',{min:12,answered:answered.length,items:12})],
   calculation:{sum:answered.reduce((s,v)=>s+v,0),imputedItems:missing,imputedValue:missing?mean:null,formula:'Soma dos 12 itens (Nenhuma=1 … Extrema=5); com 1 item em branco, ele recebe a média dos outros 11 (regra do manual da OMS). Com 2 ou mais em branco, não há escore.'},
   interpretation:'Pontuação simples do manual da OMS (12–60). O próprio manual adverte que a pontuação simples é específica da amostra e não deve ser comparada entre populações; não há faixas oficiais de gravidade para ela. A pontuação complexa (0–100, baseada em teoria de resposta ao item) não é calculada aqui.'};}
},{version:'WHODAS2-12itens-auto-OMS-UFTM2015-v1',licenseStatus:'WHO_OFFICIAL_PT_BR_MANUAL',source:'https://www.who.int/standards/classifications/international-classification-of-functioning-disability-and-health/who-disability-assessment-schedule',brazilSource:'ISBN 978-85-62599-51-4 (OMS/UFTM, 2015)',missing:'No máximo 1 item em branco (imputado pela média dos demais); 2 ou mais em branco = sem escore.',minAnswered:11,note:'Texto da versão de 12 itens auto-administrada do manual oficial em português (OMS 2010; tradução autorizada UFTM, Castro & Leite, 2015). As perguntas H1–H3 (número de dias), que não entram no escore, não foram incluídas. A OMS pede solicitação de permissão (permissions@who.int) para reprodução.'});

register('bctq',{
 title:'BCTQ — Questionário de Boston (túnel do carpo)',type:'likert',
 about:'Sobre dor, formigamento e dificuldades na mão e no punho.',
 intro:'As questões a seguir referem-se aos seus sintomas num período típico de 24 horas, durante as últimas duas semanas. Responda pensando na mão mais afetada. Se as duas mãos têm sintomas, avise o fisioterapeuta para receber um questionário para cada mão.',
 items:["Qual a intensidade da dor na mão ou punho que você tem à noite?", "Quantas vezes a dor na mão ou punho acordou você durante uma noite típica nas duas últimas semanas?", "Você usualmente tem dor na mão ou punho durante o dia?", "Com que frequência você tem dor na mão ou punho durante o dia?", "Quanto tempo, em média, duram os episódios de dor durante o dia?", "Você tem adormecimento (perda da sensibilidade) em sua mão?", "Você tem fraqueza na sua mão ou punho?", "Você tem sensação de formigamento em sua mão?", "Qual a intensidade do adormecimento (perda da sensibilidade) ou do formigamento à noite?", "Com que frequência o adormecimento ou o formigamento acordaram você durante uma noite típica nas duas últimas semanas?", "Você tem dificuldade em pegar e usar pequenos objetos, tais como chaves ou canetas?", "Escrever", "Abotoar as roupas", "Segurar um livro enquanto lê", "Segurar o telefone", "Trabalhos domésticos", "Abrir tampa de um vidro", "Carregar sacos de supermercados", "Tomar banho e vestir-se"],
 optsPerItem:[["Eu não tenho dor na mão ou no punho à noite", "Pouca dor", "Dor moderada", "Dor intensa", "Dor muito intensa"], ["Nenhuma", "Uma", "Duas a três vezes", "Quatro a cinco vezes", "Mais que cinco vezes"], ["Eu nunca tenho dor durante o dia", "Eu tenho pouca dor durante o dia", "Eu tenho dor moderada durante o dia", "Eu tenho dor intensa durante o dia", "Eu tenho dor muito intensa durante o dia"], ["Nunca", "Uma ou duas vezes por dia", "Três a cinco vezes por dia", "Mais que cinco vezes por dia", "A dor é constante"], ["Eu nunca tenho dor durante o dia", "Menos que 10 minutos", "De 10 a 60 minutos", "Mais que 60 minutos", "A dor é constante durante o dia"], ["Não", "Eu tenho pouco adormecimento", "Eu tenho adormecimento moderado", "Eu tenho adormecimento intenso", "Eu tenho adormecimento muito intenso"], ["Sem fraqueza", "Pouca fraqueza", "Fraqueza moderada", "Fraqueza intensa", "Fraqueza muito intensa"], ["Sem formigamento", "Pouco formigamento", "Formigamento moderado", "Formigamento intenso", "Formigamento muito intenso"], ["Eu não tenho adormecimento ou formigamento à noite", "Pouca", "Moderada", "Intensa", "Muito intensa"], ["Nenhuma", "Uma", "Duas a três vezes", "Quatro a cinco vezes", "Mais que cinco vezes"], ["Sem dificuldade", "Pouca dificuldade", "Dificuldade moderada", "Dificuldade intensa", "Dificuldade muito intensa"], ["Nenhuma dificuldade", "Pouca dificuldade", "Dificuldade moderada", "Dificuldade intensa", "Não pode realizar atividade de jeito nenhum, por causa dos sintomas das mãos e punhos"], ["Nenhuma dificuldade", "Pouca dificuldade", "Dificuldade moderada", "Dificuldade intensa", "Não pode realizar atividade de jeito nenhum, por causa dos sintomas das mãos e punhos"], ["Nenhuma dificuldade", "Pouca dificuldade", "Dificuldade moderada", "Dificuldade intensa", "Não pode realizar atividade de jeito nenhum, por causa dos sintomas das mãos e punhos"], ["Nenhuma dificuldade", "Pouca dificuldade", "Dificuldade moderada", "Dificuldade intensa", "Não pode realizar atividade de jeito nenhum, por causa dos sintomas das mãos e punhos"], ["Nenhuma dificuldade", "Pouca dificuldade", "Dificuldade moderada", "Dificuldade intensa", "Não pode realizar atividade de jeito nenhum, por causa dos sintomas das mãos e punhos"], ["Nenhuma dificuldade", "Pouca dificuldade", "Dificuldade moderada", "Dificuldade intensa", "Não pode realizar atividade de jeito nenhum, por causa dos sintomas das mãos e punhos"], ["Nenhuma dificuldade", "Pouca dificuldade", "Dificuldade moderada", "Dificuldade intensa", "Não pode realizar atividade de jeito nenhum, por causa dos sintomas das mãos e punhos"], ["Nenhuma dificuldade", "Pouca dificuldade", "Dificuldade moderada", "Dificuldade intensa", "Não pode realizar atividade de jeito nenhum, por causa dos sintomas das mãos e punhos"]],
 complete:a=>a.slice(0,11).some(Number.isInteger)&&a.slice(11).some(Number.isInteger),
 score:a=>{const m=arr=>{const v=arr.filter(Number.isInteger).map(x=>x+1);return {mean:v.reduce((s,x)=>s+x,0)/v.length,n:v.length};};const s=m(a.slice(0,11)),f=m(a.slice(11));
  return {metrics:[metric('BCTQ — gravidade dos sintomas (EGS)',s.mean,5,'Maior = sintomas mais graves (1–5)',{min:1,answered:s.n,items:11}),metric('BCTQ — estado funcional (EEF)',f.mean,5,'Maior = maior dificuldade funcional (1–5)',{min:1,answered:f.n,items:8})],
   calculation:{formula:'Média das respostas (1–5) em cada escala; perguntas sem resposta ou marcadas "não se aplica" são excluídas do cálculo.'},
   interpretation:'Sem faixas oficiais de gravidade na versão brasileira. Cada escala varia de 1 (sem sintoma/dificuldade) a 5 (máximo).'};}
},{version:'BCTQ-Brasil-Campos2003-v1',licenseStatus:'OPEN_ACCESS_ARTICLE',source:'https://doi.org/10.2106/00004623-199311000-00002',brazilSource:'https://doi.org/10.1590/S0004-282X2003000100009',missing:'Perguntas sem resposta ou "não se aplica" saem da média; cada escala precisa de ao menos uma resposta.',minAnswered:0,note:'Texto da versão brasileira validada (Campos et al., 2003), conforme reproduzida no Anexo 1 de Meirelles et al., Acta Ortop Bras 2006 (acesso aberto). Na alternativa 5 da pergunta 10, a fonte reproduzida traz "muito intensa", evidente erro de transcrição; foi usada "mais que cinco vezes", como na pergunta 2 e no original. Aplicar um questionário por mão.'});
CURRENT_VALIDATED_INSTRUMENTS.bctq.answerPolicy.allowNA=true;

register('lysholm',{
 title:'Lysholm — questionário específico para sintomas do joelho',type:'likert',
 about:'Sobre sintomas e limitações do seu joelho.',
 intro:'Estas perguntas são sobre o seu joelho afetado. Para cada tema, escolha a opção que melhor descreve como você está hoje.',
 items:["Mancar", "Apoio", "Travamento", "Instabilidade", "Dor", "Inchaço", "Subindo escadas", "Agachamento"],
 optsPerItem:[["Nunca", "Leve ou periodicamente", "Intenso e constantemente"], ["Nenhum", "Bengala ou muleta", "Impossível"], ["Nenhum travamento ou sensação de travamento", "Tem sensação, mas sem travamento", "Travamento ocasional", "Frequente", "Articulação (junta) travada no exame"], ["Nunca falseia", "Raramente, durante atividades atléticas ou outros exercícios pesados", "Frequentemente durante atividades atléticas ou outros exercícios pesados (ou incapaz de participação)", "Ocasionalmente em atividades diárias", "Frequentemente em atividades diárias", "Em cada passo"], ["Nenhuma", "Inconstante ou leve durante exercícios pesados", "Marcada durante exercícios pesados", "Marcada durante ou após caminhar mais de 2 Km", "Marcada durante ou após caminhar menos de 2 Km", "Constante"], ["Nenhum", "Com exercícios pesados", "Com exercícios comuns", "Constante"], ["Nenhum problema", "Levemente prejudicado", "Um degrau cada vez", "Impossível"], ["Nenhum problema", "Levemente prejudicado", "Não além de 90 graus", "Impossível"]],
 score:a=>{const P=[[5, 3, 0], [5, 2, 0], [15, 10, 6, 2, 0], [25, 20, 15, 10, 5, 0], [25, 20, 15, 10, 5, 0], [10, 6, 2, 0], [10, 6, 2, 0], [5, 4, 2, 0]];const s=a.reduce((acc,v,i)=>acc+P[i][v],0);const cls=s>=95?'excelente (95–100)':s>=84?'bom (84–94)':s>=65?'regular (65–83)':'ruim (≤64)';
  return {metrics:[metric('Lysholm',s,100,'Maior = melhor (0–100)')],calculation:{sum:s,formula:'Soma dos pontos de cada item (mancar 5, apoio 5, travamento 15, instabilidade 25, dor 25, inchaço 10, escadas 10, agachamento 5).'},
   interpretation:'Classificação descrita na versão brasileira (Peccin et al., 2006): '+cls+'.'};}
},{version:'Lysholm-Brasil-Peccin2006-v1',licenseStatus:'OPEN_ACCESS_ARTICLE',source:'https://doi.org/10.1177/036354658201000306',brazilSource:'https://doi.org/10.1590/S1413-78522006000500008',missing:'8/8; sem imputação.',note:'Itens e pontuação do Quadro 1 da versão brasileira (Peccin et al., 2006, acesso aberto). A validação brasileira foi feita por entrevista; as explicações em linguagem simples (💡) são do sistema, não do instrumento. A opção "articulação travada no exame" depende de observação clínica.'});

register('pcl5',{
 title:'PCL-5 — Lista de verificação de estresse pós-traumático',type:'likert',
 about:'Sobre como você tem se sentido depois de uma experiência muito estressante, como um acidente.',
 intro:'Abaixo há uma lista de problemas que as pessoas às vezes apresentam em resposta a uma experiência muito estressante. Pensando em seu pior evento (por exemplo, o acidente), leia cuidadosamente cada problema e escolha a resposta que indica o quanto você tem sido incomodado por este problema no último mês.',
 items:["Lembranças indesejáveis, perturbadoras e repetitivas da experiência estressante?", "Sonhos perturbadores e repetitivos com a experiência estressante?", "De repente, sentindo ou agindo como se a experiência estressante estivesse, de fato, acontecendo de novo (como se você estivesse revivendo-a, de verdade, lá no passado)?", "Sentir-se muito chateado quando algo lembra você da experiência estressante?", "Ter reações físicas intensas quando algo lembra você da experiência estressante (por exemplo, coração apertado, dificuldades para respirar, suor excessivo)?", "Evitar lembranças, pensamentos, ou sentimentos relacionados à experiência estressante?", "Evitar lembranças externas da experiência estressante (por exemplo, pessoas, lugares, conversas, atividades, objetos ou situações)?", "Não conseguir se lembrar de partes importantes da experiência estressante?", "Ter crenças negativas intensas sobre você, outras pessoas ou o mundo (por exemplo, ter pensamentos tais como: “Eu sou ruim”, “existe algo seriamente errado comigo”, “ninguém é confiável”, “o mundo todo é perigoso”)?", "Culpar a si mesmo ou aos outros pela experiência estressante ou pelo que aconteceu depois dela?", "Ter sentimentos negativos intensos como medo, pavor, raiva, culpa ou vergonha?", "Perder o interesse em atividades que você costumava apreciar?", "Sentir-se distante ou isolado das outras pessoas?", "Dificuldades para vivenciar sentimentos positivos (por exemplo, ser incapaz de sentir felicidade ou sentimentos amorosos por pessoas próximas a você)?", "Comportamento irritado, explosões de raiva ou agir agressivamente?", "Correr muitos riscos ou fazer coisas que podem lhe causar algum mal?", "Ficar “super” alerta, vigilante ou de sobreaviso?", "Sentir-se apreensivo ou assustado facilmente?", "Ter dificuldades para se concentrar?", "Problemas para adormecer ou continuar dormindo?"],
 opts:['De modo nenhum','Um pouco','Moderadamente','Muito','Extremamente'],
 score:a=>{const s=sum(a);return {metrics:[metric('PCL-5',s,80,'Maior = mais sintomas de estresse pós-traumático (0–80)')],calculation:{sum:s,formula:'Soma dos 20 itens (0–4 cada).'},
  interpretation:'Instrumento de rastreio; não estabelece diagnóstico. Nenhum ponto de corte foi adotado automaticamente pelo sistema; o diagnóstico de TEPT exige avaliação clínica especializada.'};}
},{version:'PCL5-Brasil-Osorio2017-v1',licenseStatus:'PUBLIC_DOMAIN',source:'https://www.ptsd.va.gov/professional/assessment/adult-sr/ptsd-checklist.asp',brazilSource:'https://doi.org/10.1590/0101-60830000000107',missing:'20/20; sem imputação.',note:'Texto da versão brasileira autorizada (Osório et al., 2017). PCL-5 é de domínio público (National Center for PTSD). A lista de eventos de vida e o Critério A, que acompanham o formulário estendido, não foram incluídos.'});

register('fiqr',{
 title:'FIQR — Questionário de Impacto da Fibromialgia (revisado)',type:'likert',
 about:'Sobre o impacto da fibromialgia no seu dia a dia, nos últimos 7 dias.',
 intro:'Para cada uma das perguntas a seguir, escolha o número de 0 a 10 que melhor indica a sua situação nos últimos 7 dias. Se você não realizou uma atividade específica nos últimos 7 dias, avalie a dificuldade da última vez que você executou a atividade. Se você não conseguir realizar uma atividade, marque o 10.',
 items:["Escovar ou pentear os cabelos?", "Caminhar por 20 minutos sem parar?", "Preparar uma refeição caseira?", "Passar o aspirador de pó ou esfregar ou varrer o chão?", "Levantar e carregar uma sacola de mercado cheia?", "Subir um lance de escadas?", "Trocar a roupa de cama?", "Ficar sentado(a) continuamente por 45 minutos?", "Sair para compras de comida ou de roupas?", "Fui impedido(a) de finalizar a maioria de minhas tarefas/objetivos da semana?", "Senti-me totalmente dominado(a) pelos meus sintomas de fibromialgia?", "Por favor, avalie de zero a dez o seu nível de dor?", "Por favor, avalie de zero a dez o seu grau de disposição?", "Por favor, avalie de zero a dez a rigidez do seu corpo?", "Por favor, avalie de zero a dez o seu sono?", "Por favor, avalie de zero a dez o seu nível de depressão?", "Por favor, avalie de zero a dez o seu nível de memória?", "Por favor, avalie de zero a dez seu nível de ansiedade?", "Por favor, avalie de zero a dez o seu nível de sensibilidade à dor?", "Por favor, avalie de zero a dez o seu nível de equilíbrio?", "Por favor, avalie de zero a dez o seu nível de sensibilidade, levando em consideração: ruídos altos, luzes fortes, cheiros ou o frio?"],
 optsPerItem:[["0 — Sem dificuldade", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10 — Muita dificuldade"], ["0 — Sem dificuldade", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10 — Muita dificuldade"], ["0 — Sem dificuldade", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10 — Muita dificuldade"], ["0 — Sem dificuldade", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10 — Muita dificuldade"], ["0 — Sem dificuldade", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10 — Muita dificuldade"], ["0 — Sem dificuldade", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10 — Muita dificuldade"], ["0 — Sem dificuldade", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10 — Muita dificuldade"], ["0 — Sem dificuldade", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10 — Muita dificuldade"], ["0 — Sem dificuldade", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10 — Muita dificuldade"], ["0 — Nunca", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10 — Sempre"], ["0 — Nunca", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10 — Sempre"], ["0 — Sem dor", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10 — Dor insuportável"], ["0 — Muita energia", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10 — Sem energia"], ["0 — Sem rigidez", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10 — Rigidez severa"], ["0 — Acordei descansado", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10 — Acordei muito cansado"], ["0 — Sem depressão", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10 — Muito deprimido"], ["0 — Boa memória", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10 — Memória muito fraca"], ["0 — Sem ansiedade", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10 — Muito ansioso"], ["0 — Sem sensibilidade", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10 — Muita sensibilidade"], ["0 — Sem desequilíbrio", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10 — Desequilíbrio grave"], ["0 — Sem sensibilidade", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10 — Sensibilidade extrema"]],
 score:a=>{const f=sum(a.slice(0,9)),g=sum(a.slice(9,11)),s=sum(a.slice(11,21));const F=f/3,S=s/2,T=F+g+S;
  const band=T<=23?'remissão (≤ 23)':T<=40?'leve (> 23 a ≤ 40)':T<=63?'moderada (> 40 a ≤ 63)':T<=82?'grave (> 63 a ≤ 82)':'muito grave (> 82)';
  return {metrics:[metric('FIQR — função',F,30,'Maior = maior impacto (0–30)'),metric('FIQR — impacto geral',g,20,'Maior = maior impacto (0–20)'),metric('FIQR — sintomas',S,50,'Maior = maior impacto (0–50)'),metric('FIQR — total',T,100,'Maior = maior impacto (0–100)')],
   calculation:{functionSum:f,overallSum:g,symptomsSum:s,formula:'Função = soma dos itens 1–9 ÷ 3; impacto geral = soma dos itens 10–11; sintomas = soma dos itens 12–21 ÷ 2; total = soma dos três domínios.'},
   interpretation:'Faixa de gravidade de referência proposta na literatura internacional para o FIQR: '+band+'. Essas faixas não foram estabelecidas especificamente na validação brasileira de Paiva et al. (2013); usar como referência descritiva.'};}
},{version:'FIQR-Br-Paiva2013-GAIPA-v2',licenseStatus:'NOT_VERIFIED',source:'https://doi.org/10.1186/ar2783',brazilSource:'https://doi.org/10.1007/s10067-013-2259-0',missing:'21/21; sem imputação.',note:'Versão brasileira de Paiva et al. (Clin Rheumatol, 2013), com R. M. Bennett (autor do FIQR original) como coautor. Texto conforme o formulário do GAIPA/Departamento de Fisioterapia da UFC (gaipa.ufc.br), que cita Paiva et al. 2013. As 21 perguntas foram conferidas contra uma segunda fonte independente (Fibrodor/dorcronica.blog.br): enunciados coincidentes, com diferenças mínimas de redação; as âncoras de 5 itens de sintomas diferiam, e foram adotadas as do GAIPA, mais próximas do original em inglês. Não misturar com a FIQR-Br de Lupi et al. (Disabil Rehabil, 2017). Situação de licença de uso não verificada.'});

register('haq',{
 title:'HAQ — Questionário de Avaliação de Saúde (capacidade funcional)',type:'likert',
 about:'Sobre a sua capacidade de fazer atividades do dia a dia: vestir-se, comer, caminhar, tomar banho, pegar objetos.',
 intro:'Pensando na última semana, responda: VOCÊ É CAPAZ DE fazer cada uma das atividades a seguir? Escolha a resposta que melhor descreve a sua dificuldade.',
 items:["Vestir-se, inclusive amarrar os cordões dos sapatos e abotoar suas roupas?", "Lavar sua cabeça e seus cabelos?", "Levantar-se de maneira ereta de uma cadeira de encosto reto e sem braços?", "Deitar-se e levantar-se da cama?", "Cortar um pedaço de carne?", "Levar à boca um copo ou uma xícara cheia de café, leite ou água?", "Abrir um saco de leite comum?", "Caminhar em lugares planos?", "Subir 5 degraus?", "Lavar seu corpo inteiro e secá-lo após o banho?", "Tomar um banho de chuveiro?", "Sentar-se e levantar-se de um vaso sanitário?", "Levantar os braços e pegar um objeto de aproximadamente 2,5 quilos que está posicionado pouco acima da cabeça?", "Curvar-se para pegar suas roupas no chão?", "Segurar-se em pé no ônibus ou metrô?", "Abrir potes ou vidros de conservas que tenham sido previamente abertos?", "Abrir e fechar torneiras?", "Fazer compras nas redondezas aonde mora?", "Entrar e sair de um ônibus?", "Realizar tarefas tais como usar a vassoura para varrer e rodo para puxar a água?"],
 opts:['Sem qualquer dificuldade','Com alguma dificuldade','Com muita dificuldade','Incapaz de fazer'],
 score:a=>{const G=[[0,1],[2,3],[4,5,6],[7,8],[9,10,11],[12,13],[14,15,16],[17,18,19]];const names=['vestir-se','levantar-se','alimentar-se','caminhar','higiene pessoal','alcançar objetos','apreender objetos','outras atividades'];
  const comp=G.map(g=>Math.max(...g.map(i=>a[i])));const m=comp.reduce((s,v)=>s+v,0)/8;
  const band=m<=1?'leve (0 a 1)':m<=2?'moderada (> 1 a 2)':'grave (> 2 a 3)';
  return {metrics:[metric('HAQ',m,3,'Maior = maior incapacidade (0–3)')],calculation:{components:Object.fromEntries(names.map((n,i)=>[n,comp[i]])),formula:'Média aritmética dos maiores escores de cada um dos 8 componentes (formulário do PCDT/SUS).'},
   interpretation:'Incapacidade funcional '+band+', segundo faixas descritivas usadas na literatura brasileira. Não inclui o ajuste por uso de apoio, bengala ou órteses descrito por Ferraz (1990): se o paciente usa algum dispositivo, considerar isso na análise.'};}
},{version:'HAQ-Br-Ferraz1990-Tabela1-v2',licenseStatus:'BRAZILIAN_OFFICIAL_PROTOCOL',source:'https://doi.org/10.1002/art.1780230208',brazilSource:'Ferraz MB. Tradução para o português e validação do questionário para avaliar a capacidade funcional Stanford Health Assessment Questionnaire. Tese (Doutorado), Escola Paulista de Medicina/UNIFESP, 1990, Tabela 1. https://repositorio.unifesp.br/handle/11600/13967',missing:'20/20; sem imputação.',note:'Texto da Tabela 1 da tese original de Ferraz (EPM/UNIFESP, 1990), "Versão em português do HAQ", com a pergunta-guia "Você é capaz de:" e o período da semana anterior, ambos descritos na tese. Ortografia atualizada (acentos e vírgula decimal), sem mudança de redação. Comparado item a item com o formulário do SUS (SES-MS, PCDT Artrite Reumatoide): 10 itens idênticos e 10 com pequenas diferenças de redação no formulário do SUS, sem mudança de sentido; adotada a redação da tese. Pontuação conforme a tese: nota do componente = maior nota entre suas questões; escore final = média dos 8 componentes (0 a 3). A tese descreve que, quando a atividade é feita com auxílio de apoio, bengala ou órteses, a nota do componente é elevada para 3; essa regra não é aplicada automaticamente porque o formulário não contém a seção de dispositivos (o HAQ-DI de Stanford usa elevação para 2, não 3).'});

register('quickdash',{
 title:'QuickDASH — Disfunções do braço, ombro e mão',type:'likert',
 about:'Sobre sintomas e dificuldades com o braço, o ombro ou a mão, na semana passada.',
 intro:'Esse questionário pergunta sobre seus sintomas, assim como suas habilidades para fazer certas atividades. Por favor responda cada questão, baseando-se em sua condição na semana passada. Se você não teve a oportunidade de fazer uma das atividades na semana passada, por favor, tente estimar qual resposta seria a mais correta. Não importa qual mão ou braço você usa para fazer a atividade; por favor, responda baseando-se na sua habilidade independentemente da forma como você faz a tarefa.',
 items:["Abrir um vidro novo ou com a tampa muito apertada.", "Fazer tarefas domésticas pesadas (por exemplo: lavar paredes, lavar o chão).", "Carregar uma sacola ou uma maleta.", "Lavar suas costas.", "Usar uma faca para cortar alimentos.", "Atividades recreativas que exigem alguma força ou impacto nos braços, ombros ou mãos (por exemplo: jogar vôlei, martelar).", "Durante a semana passada, em que ponto o seu problema com braço, ombro ou mão afetaram suas atividades normais com família, amigos, vizinhos ou colegas?", "Durante a semana passada, o seu trabalho ou outras atividades diárias regulares foram limitadas devido ao seu problema com braço, ombro ou mão?", "Dor no braço, ombro ou mão.", "Desconforto na pele (alfinetadas) no braço, ombro ou mão.", "Durante a semana passada, quanto de dificuldade você teve para dormir por causa da dor no seu braço, ombro ou mão?"],
 optsPerItem:[["Não houve dificuldade", "Houve pouca dificuldade", "Houve dificuldade moderada", "Dificuldade severa", "Não conseguiu fazer"], ["Não houve dificuldade", "Houve pouca dificuldade", "Houve dificuldade moderada", "Dificuldade severa", "Não conseguiu fazer"], ["Não houve dificuldade", "Houve pouca dificuldade", "Houve dificuldade moderada", "Dificuldade severa", "Não conseguiu fazer"], ["Não houve dificuldade", "Houve pouca dificuldade", "Houve dificuldade moderada", "Dificuldade severa", "Não conseguiu fazer"], ["Não houve dificuldade", "Houve pouca dificuldade", "Houve dificuldade moderada", "Dificuldade severa", "Não conseguiu fazer"], ["Não houve dificuldade", "Houve pouca dificuldade", "Houve dificuldade moderada", "Dificuldade severa", "Não conseguiu fazer"], ["Não afetou", "Afetou pouco", "Afetou moderadamente", "Afetou muito", "Afetou extremamente"], ["Não limitou", "Limitou pouco", "Limitou moderadamente", "Limitou muito", "Não conseguiu fazer"], ["Nenhuma", "Pouca", "Moderada", "Severa", "Extrema"], ["Nenhuma", "Pouca", "Moderada", "Severa", "Extrema"], ["Não houve dificuldade", "Pouca dificuldade", "Dificuldade moderada", "Dificuldade severa", "Tão difícil que eu não pude dormir"]],
 complete:a=>a.filter(v=>Number.isInteger(v)).length>=10,
 score:a=>{const v=a.filter(Number.isInteger).map(x=>x+1);const n=v.length;const s=v.reduce((p,c)=>p+c,0);const sc=((s/n)-1)*25;
  return {metrics:[metric('QuickDASH',sc,100,'Maior = maior incapacidade (0–100)',{answered:n,items:11})],calculation:{sum:s,answered:n,formula:'[(soma das respostas ÷ n) − 1] × 25, sendo n o número de respostas válidas; não calculado com mais de 1 item sem resposta.'},
   interpretation:'Escore de 0 (sem incapacidade) a 100 (incapacidade mais grave). O instrumento não tem faixas oficiais de gravidade.'};}
},{version:'QuickDASH-Br-Bena2015-Anexo1-v1',licenseStatus:'NOT_VERIFIED',source:'https://doi.org/10.2106/JBJS.D.02068',brazilSource:'Texto do Anexo 1 de Bená MI. Validação da versão brasileira do questionário QuickDASH em pacientes portadores de sequelas de queimaduras. Monografia, Programa de Aprimoramento Profissional SES-SP/FUNDAP, HC-FMRP/USP, 2015.',missing:'No máximo 1 item sem resposta (n ≥ 10).',minAnswered:10,note:'Texto do Anexo 1 de Bená MI. Validação da versão brasileira do questionário QuickDASH em pacientes portadores de sequelas de queimaduras. Monografia, Programa de Aprimoramento Profissional SES-SP/FUNDAP, HC-FMRP/USP, 2015. Fórmula oficial reproduzida no próprio anexo. A monografia não identifica qual tradução brasileira reproduz. Os direitos do DASH/QuickDASH pertencem ao Institute for Work & Health (Toronto); a permissão para uso em sistema eletrônico não foi verificada (consultar dash.iwh.on.ca).'});
CURRENT_VALIDATED_INSTRUMENTS.quickdash.answerPolicy.allowNA=true;

register('quickdash_trab',{
 title:'QuickDASH — módulo trabalho (opcional)',type:'likert',
 about:'Sobre o impacto do problema no braço, ombro ou mão no seu trabalho, na semana passada.',
 intro:'As questões seguintes perguntam sobre o impacto do seu problema no braço, ombro ou mão em sua habilidade de trabalhar (incluindo tarefas domésticas se esta é sua principal função). Por favor, escolha a resposta que melhor descreve sua habilidade física na semana passada. Você teve alguma dificuldade para:',
 items:["Uso de sua técnica habitual para seu trabalho?", "Fazer seu trabalho usual por causa de dor em seu braço, ombro ou mão?", "Fazer seu trabalho tão bem quanto você gostaria?", "Usar a mesma quantidade de tempo fazendo seu trabalho?"],
 opts:["Sem dificuldade", "Pouca dificuldade", "Dificuldade moderada", "Dificuldade severa", "Não conseguiu fazer"],
 score:a=>{const v=a.map(x=>x+1);const s=v.reduce((p,c)=>p+c,0);const sc=((s/4)-1)*25;
  return {metrics:[metric('QuickDASH — trabalho',sc,100,'Maior = maior incapacidade no trabalho (0–100)')],calculation:{sum:s,formula:'[(soma das 4 respostas ÷ 4) − 1] × 25; exige as 4 respostas.'},
   interpretation:'Módulo opcional do QuickDASH, pontuado separadamente; não entra no escore principal. Sem faixas oficiais de gravidade.'};}
},{version:'QuickDASH-Trab-Br-Bena2015-Anexo1-v1',licenseStatus:'NOT_VERIFIED',source:'https://doi.org/10.2106/JBJS.D.02068',brazilSource:'Texto do Anexo 1 de Bená MI. Validação da versão brasileira do questionário QuickDASH em pacientes portadores de sequelas de queimaduras. Monografia, Programa de Aprimoramento Profissional SES-SP/FUNDAP, HC-FMRP/USP, 2015.',missing:'4/4; sem imputação.',note:'Texto do Anexo 1 de Bená MI. Validação da versão brasileira do questionário QuickDASH em pacientes portadores de sequelas de queimaduras. Monografia, Programa de Aprimoramento Profissional SES-SP/FUNDAP, HC-FMRP/USP, 2015. Aplicar apenas para quem trabalha (ou cuja principal função são tarefas domésticas). Direitos do Institute for Work & Health; permissão para uso eletrônico não verificada.'});

register('odi',{
 title:'ODI — Índice de Incapacidade de Oswestry (versão brasileira)',type:'likert',
 about:'Sobre como o seu problema nas costas ou nas pernas afeta o seu dia a dia.',
 intro:'Por favor, responda esse questionário. Ele foi desenvolvido para obter informações sobre como seu problema nas costas ou pernas tem afetado a sua capacidade de realizar as atividades da vida diária. Por favor, responda a todas as seções. Assinale em cada uma delas apenas a resposta que mais claramente descreve a sua condição no dia de hoje.',
 items:["Seção 1 – Intensidade da dor", "Seção 2 – Cuidados pessoais (lavar-se, vestir-se, etc.)", "Seção 3 – Levantar objetos", "Seção 4 – Caminhar", "Seção 5 – Sentar", "Seção 6 – Ficar em pé", "Seção 7 – Dormir", "Seção 8 – Vida sexual", "Seção 9 – Vida social", "Seção 10 – Locomoção (ônibus, carro, táxi)"],
 optsPerItem:[["Não sinto dor no momento.", "A dor é muito leve no momento.", "A dor é moderada no momento.", "A dor é razoavelmente intensa no momento.", "A dor é muito intensa no momento.", "A dor é a pior que se pode imaginar no momento."], ["Posso cuidar de mim mesmo normalmente sem que isso aumente a dor.", "Posso cuidar de mim mesmo normalmente, mas sinto muita dor.", "Sinto dor ao cuidar de mim mesmo e faço isso lentamente e com cuidado.", "Necessito de alguma ajuda, porém consigo fazer a maior parte dos meus cuidados pessoais.", "Necessito de ajuda diária na maioria dos aspectos de meus cuidados pessoais.", "Não consigo me vestir, lavo-me com dificuldade e permaneço na cama."], ["Consigo levantar objetos pesados sem aumentar a dor.", "Consigo levantar objetos pesados, mas isso aumenta a dor.", "A dor me impede de levantar objetos pesados do chão, mas consigo levantá-los se estiverem convenientemente posicionados, por exemplo, sobre uma mesa.", "A dor me impede de levantar objetos pesados, mas consigo levantar objetos leves a moderados, se estiverem convenientemente posicionados.", "Consigo levantar apenas objetos muito leves.", "Não consigo levantar ou carregar absolutamente nada."], ["A dor não me impede de caminhar qualquer distância.", "A dor me impede de caminhar mais de 1.600 metros (aproximadamente 16 quarteirões de 100 metros).", "A dor me impede de caminhar mais de 800 metros (aproximadamente 8 quarteirões de 100 metros).", "A dor me impede de caminhar mais de 400 metros (aproximadamente 4 quarteirões de 100 metros).", "Só consigo andar usando uma bengala ou muletas.", "Fico na cama a maior parte do tempo e preciso me arrastar para ir ao banheiro."], ["Consigo sentar em qualquer tipo de cadeira durante o tempo que quiser.", "Consigo sentar em uma cadeira confortável durante o tempo que quiser.", "A dor me impede de ficar sentado por mais de 1 hora.", "A dor me impede de ficar sentado por mais de meia hora.", "A dor me impede de ficar sentado por mais de 10 minutos.", "A dor me impede de sentar."], ["Consigo ficar em pé o tempo que quiser sem aumentar a dor.", "Consigo ficar em pé durante o tempo que quiser, mas isso aumenta a dor.", "A dor me impede de ficar em pé por mais de 1 hora.", "A dor me impede de ficar em pé por mais de meia hora.", "A dor me impede de ficar em pé por mais de 10 minutos.", "A dor me impede de ficar em pé."], ["Meu sono nunca é perturbado pela dor.", "Meu sono é ocasionalmente perturbado pela dor.", "Durmo menos de 6 horas por causa da dor.", "Durmo menos de 4 horas por causa da dor.", "Durmo menos de 2 horas por causa da dor.", "A dor me impede totalmente de dormir."], ["Minha vida sexual é normal e não aumenta minha dor.", "Minha vida sexual é normal, mas causa um pouco mais de dor.", "Minha vida sexual é quase normal, mas causa muita dor.", "Minha vida sexual é severamente limitada pela dor.", "Minha vida sexual é quase ausente por causa da dor.", "A dor me impede de ter uma vida sexual."], ["Minha vida social é normal e não aumenta a dor.", "Minha vida social é normal, mas aumenta a dor.", "A dor não tem nenhum efeito significativo na minha vida social, porém limita alguns interesses que demandam mais energia, como por exemplo, esporte, etc.", "A dor tem restringido minha vida social e não saio de casa com tanta frequência.", "A dor tem restringido minha vida social ao meu lar.", "Não tenho vida social por causa da dor."], ["Posso ir a qualquer lugar sem sentir dor.", "Posso ir a qualquer lugar, mas isso aumenta a dor.", "A dor é intensa, mas consigo me locomover durante 2 horas.", "A dor restringe-me a locomoções de menos de 1 hora.", "A dor restringe-me a pequenas locomoções necessárias de menos de 30 minutos.", "A dor me impede de me locomover, exceto para receber tratamento."]],
 complete:a=>a.filter(v=>Number.isInteger(v)).length>=9,
 score:a=>{const v=a.filter(Number.isInteger);const s=v.reduce((p,c)=>p+c,0);const max=v.length*5;const pct=s/max*100;
  const band=pct<=20?'incapacidade mínima (0–20%)':pct<=40?'incapacidade moderada (21–40%)':pct<=60?'incapacidade severa (41–60%)':pct<=80?'paciente que se apresenta inválido (61–80%)':'indivíduo restrito ao leito (81–100%)';
  return {metrics:[metric('ODI',pct,100,'Maior = maior incapacidade (0–100%)',{answered:v.length,items:10})],calculation:{sum:s,maxPossible:max,answered:v.length,formula:'Soma das seções ÷ (5 × número de seções respondidas) × 100.'},
   interpretation:'Classificação: '+band+'. A diferença mínima detectável é de cerca de 10 pontos percentuais.'};}
},{version:'ODI-Br-Vigatto2007-3fontes-v1',licenseStatus:'NOT_VERIFIED',source:'https://doi.org/10.1097/00007632-200011150-00017',brazilSource:'Vigatto R, Alexandre NMC, Correa Filho HR. Development of a Brazilian Portuguese version of the Oswestry Disability Index. Spine 2007;32(4):481-486.',missing:'No máximo 1 seção sem resposta ou não aplicável; o denominador é ajustado.',minAnswered:9,note:"Texto da versão brasileira do Oswestry (atribuída a Vigatto et al., Spine 2007), conforme o Anexo 2 do projeto de mestrado de J. M. A. Tavares (UTFPR), conferido com duas fontes independentes: o formulário do Instituto Amato de Neurocirurgia (texto completo) e trechos do formulário identificado como Índice Oswestry 2.0. Seções 2, 4, 5, 7 e 9 idênticas; erros de digitação do projeto ('isso aumentar a dor', seções 3 e 6) corrigidos para 'aumenta', como nas demais fontes; seção 10, opções 3 e 4, adotada a redação das duas outras fontes ('restringe-me a locomoções'); seção 1 opção 1 ('muito leve'), seção 8 opção 5 e seção 10 opção 5 mantidas conforme o projeto, mais próximas do original em inglês. Uma seção pode ficar sem resposta ou marcada como não se aplica (regra de Fairbank & Pynsent, 2000). Direitos do ODI: Mapi Research Trust; permissão para uso eletrônico não verificada."});
CURRENT_VALIDATED_INSTRUMENTS.odi.answerPolicy.allowNA=true;

register('phq9',{
 title:'PHQ-9 — Questionário sobre a Saúde do Paciente (depressão)',type:'likert',
 about:'Sobre como você tem se sentido emocionalmente nas últimas duas semanas.',
 intro:'Durante as duas últimas semanas, com que frequência você foi incomodado/a por qualquer um dos problemas abaixo?',
 items:['Pouco interesse ou pouco prazer em fazer as coisas','Se sentir “para baixo”, deprimido/a ou sem perspectiva','Dificuldade para pegar no sono ou permanecer dormindo, ou dormir mais do que de costume','Se sentir cansado/a ou com pouca energia','Falta de apetite ou comendo demais','Se sentir mal consigo mesmo/a — ou achar que você é um fracasso ou que decepcionou sua família ou você mesmo/a','Dificuldade para se concentrar nas coisas, como ler o jornal ou ver televisão','Lentidão para se movimentar ou falar, a ponto das outras pessoas perceberem? Ou o oposto – estar tão agitado/a ou irrequieto/a que você fica andando de um lado para o outro muito mais do que de costume','Pensar em se ferir de alguma maneira ou que seria melhor estar morto/a'],
 opts:["Nenhuma vez", "Vários dias", "Mais da metade dos dias", "Quase todos os dias"],
 score:a=>{const s=sum(a);const band=s<=4?'sintomas mínimos (0–4)':s<=9?'sintomas leves (5–9)':s<=14?'sintomas moderados (10–14)':s<=19?'sintomas moderadamente graves (15–19)':'sintomas graves (20–27)';
  return {metrics:[metric('PHQ-9',s,27,'Maior = maior intensidade de sintomas depressivos')],calculation:{sum:s,formula:'Soma dos 9 itens (0–3 cada)',denominator:27},
   interpretation:'Faixa descrita pelos autores (Kroenke et al., 2001): '+band+'. Instrumento de rastreio; não estabelece diagnóstico isoladamente.'+(a[8]>0?' ATENÇÃO: item 9 (pensamentos de se ferir ou de morte) respondido acima de zero — requer avaliação clínica direta e orientação de busca de cuidado em saúde mental.':'')};}
},{version:'PHQ9-ptBR-Pfizer-Santos2013-v1',licenseStatus:'PUBLIC_DOMAIN',source:'https://www.phqscreeners.com',brazilSource:'https://doi.org/10.1590/0102-311X00144612',missing:'9/9; sem imputação.',note:'Domínio público: os autores/Pfizer dispensam permissão para reproduzir, traduzir e exibir. Versão brasileira validada por Santos et al. (2013). A 10ª pergunta (impacto funcional), que não entra no escore, não foi incluída.'});

register('gad7',{
 title:'GAD-7 — Escala de Ansiedade Generalizada',type:'likert',
 about:'Sobre preocupação e ansiedade nas últimas duas semanas.',
 intro:'Durante as duas últimas semanas, com que frequência você foi incomodado/a por qualquer um dos problemas abaixo?',
 items:['Sentir-se nervoso, ansioso ou no limite','Não ser capaz de parar ou controlar a preocupação','Preocupar-se muito com coisas diferentes','Problemas para relaxar','Sentir-se tão inquieto a ponto de ser difícil ficar parado','Tornar-se facilmente aborrecido ou irritado','Sentir medo, como se algo terrível pudesse acontecer'],
 opts:["Nenhuma vez", "Vários dias", "Mais da metade dos dias", "Quase todos os dias"],
 score:a=>{const s=sum(a);const band=s<=4?'sintomas mínimos (0–4)':s<=9?'sintomas leves (5–9)':s<=14?'sintomas moderados (10–14)':'sintomas graves (15–21)';
  return {metrics:[metric('GAD-7',s,21,'Maior = maior intensidade de sintomas ansiosos')],calculation:{sum:s,formula:'Soma dos 7 itens (0–3 cada)',denominator:21},
   interpretation:'Faixa descrita pelos autores (Spitzer et al., 2006): '+band+'. Ponto de corte de rastreio positivo proposto pelos autores: ≥10. Instrumento de rastreio; não estabelece diagnóstico isoladamente.'};}
},{version:'GAD7-ptBR-Pfizer-Moreno2016-v1',licenseStatus:'PUBLIC_DOMAIN',source:'https://www.phqscreeners.com',brazilSource:'https://doi.org/10.9788/TP2016.1-25',missing:'7/7; sem imputação.',note:'Domínio público: os autores/Pfizer dispensam permissão para reproduzir, traduzir e exibir. Versão brasileira estudada por Moreno et al. (2016). A 8ª pergunta (impacto funcional), que não entra no escore, não foi incluída.'});

register('tsk13',{
 title:'TSK-13 Brasil — Escala Tampa de Cinesiofobia',type:'likert',
 intro:'Indique o quanto você concorda com cada afirmação. Versão de 13 itens; a evidência brasileira específica citada para esta versão foi obtida em adultos com enxaqueca.',
 items:['Tenho medo de me machucar, se eu fizer exercícios.','Se eu tentasse superar esse medo, minha dor aumentaria.','Meu corpo está dizendo que alguma coisa muito errada está acontecendo comigo.','As pessoas não estão levando minha condição médica a sério.','A lesão colocou meu corpo em risco para o resto da minha vida.','A dor sempre significa que o meu corpo está machucado.','Tenho medo de que eu possa me machucar acidentalmente.','A atitude mais segura que posso tomar para prevenir a piora da minha dor é, simplesmente, ser cuidadoso para não fazer nenhum movimento desnecessário.','Eu não teria tanta dor se algo realmente perigoso não estivesse acontecendo no meu corpo.','A dor me avisa quando devo parar o exercício para eu não me machucar.','Não é realmente seguro para uma pessoa, com problemas iguais aos meus, ser ativo fisicamente.','Não posso fazer todas as coisas que as pessoas normais fazem, pois me machuco facilmente.','Ninguém deveria fazer exercícios, quando está com dor.'],
 opts:['Discordo totalmente','Discordo parcialmente','Concordo parcialmente','Concordo totalmente'],
 score:a=>({metrics:[metric('TSK-13',sum(a)+13,52,'Maior = maior medo do movimento',{min:13})],calculation:{originalItemNumbers:[1,2,3,5,6,7,9,10,11,13,14,15,17],reversedItems:[],formula:'Soma de 13 respostas recodificadas para 1–4'},interpretation:'Sem ponto de corte universal. A versão de 13 itens exclui os quatro itens reversos da TSK-17.'})
},{version:'TSK13-BR-Siqueira2007-migraine2024-v1',licenseStatus:'PUBLISHED_CC_BY_FORM',source:'https://doi.org/10.1590/S1413-78522007000100004',brazilSource:'https://pmc.ncbi.nlm.nih.gov/articles/PMC11327810/',missing:'13/13; sem imputação.',note:'Texto brasileiro de Siqueira et al.; seleção de 13 itens conforme estudo de 2024 em enxaqueca. Não extrapolar a validade para toda população pericial.'});

register('dn4',{
 title:'DN4-interview — 7 itens',type:'yesno',
 intro:'Responda sobre a mesma região dolorosa em todas as questões. Os três primeiros itens descrevem características da dor; os quatro últimos, sintomas associados nessa região. Esta aplicação não inclui exame sensitivo.',
 items:['A sua dor tem a característica: queimação?','A sua dor tem a característica: sensação de frio dolorosa?','A sua dor tem a característica: choque elétrico?','Há formigamento na mesma região da dor?','Há alfinetada e agulhada na mesma região da dor?','Há dormência na mesma região da dor?','Há coceira na mesma região da dor?'],
 score:a=>({metrics:[metric('DN4-interview',sum(a),7,'Maior = mais descritores neuropáticos')],calculation:{positiveAnswers:sum(a),cutoff:3},interpretation:sum(a)>=3?'Resultado sugestivo de componente neuropático (≥ 3/7); não estabelece diagnóstico.':'Abaixo do ponto de corte de 3/7; não exclui componente neuropático.'})
},{version:'DN4i-BR-7-fracture2024-v1',licenseStatus:'CLINICAL_TOOL_SFETD',source:'https://www.sfetd-douleur.org/outils-specifiques/',brazilSource:'https://doi.org/10.1055/s-0044-1779686',missing:'7/7; sem imputação.',note:'DN4i: apenas entrevista, sem os três itens de exame do DN4 completo. Estudo brasileiro de 2024 após cirurgia de fratura; não confundir corte ≥3/7 com ≥4/10.'});

const WIQ_WEIGHTS=[[20,50,150,300,600,900,1500],[1.5,2,3,5],[12,24,36]];
register('wiq',{
 title:'WIQ Brasil — distância, velocidade e escadas',type:'likert',
 intro:'Informe o grau de dificuldade no último mês. Nas questões de distância, considere superfície plana, sem parar para descansar. Nas questões de velocidade, considere caminhar um quarteirão. Nas questões de escadas, considere subir sem parar para descansar. Esta aplicação contém os 14 itens dos três domínios funcionais pontuados.',
 items:['Caminhar em lugares fechados, como dentro de casa?','Caminhar 5 metros?','Caminhar 45 metros (meio quarteirão)?','Caminhar 90 metros (um quarteirão)?','Caminhar 180 metros (dois quarteirões)?','Caminhar 270 metros (três quarteirões)?','Caminhar 450 metros (cinco quarteirões)?','Caminhar um quarteirão lentamente (2,4 km/h)?','Caminhar um quarteirão em velocidade média (3,2 km/h)?','Caminhar um quarteirão rapidamente (4,8 km/h)?','Correr um quarteirão (8 km/h)?','Subir um lance de escada (8 degraus)?','Subir dois lances de escada (16 degraus)?','Subir três lances de escada (24 degraus)?'],
 opts:['Nenhuma','Leve','Razoável','Muita','Incapaz'],
 score:a=>{
  const groups=[a.slice(0,7),a.slice(7,11),a.slice(11,14)],names=['WIQ distância','WIQ velocidade','WIQ escadas'];
  const numerators=groups.map((g,d)=>sum(g.map((v,i)=>(4-v)*WIQ_WEIGHTS[d][i]))),denominators=WIQ_WEIGHTS.map(w=>4*sum(w));
  return {metrics:numerators.map((v,i)=>metric(names[i],v/denominators[i]*100,100,'Maior = melhor capacidade de marcha')),calculation:{numerators,denominators,weights:WIQ_WEIGHTS,noGlobalScore:true}};
 }
},{version:'WIQ-BR-RittiDias2009-functional14-v1',licenseStatus:'PUBLISHED_CC_BY_FORM',source:'https://doi.org/10.1590/S0066-782X2009000200011',brazilSource:'https://doi.org/10.1590/S0066-782X2009000200011',missing:'14/14 nos domínios funcionais; sem imputação.',note:'Preserva as distâncias publicadas na versão brasileira, inclusive 5 m no segundo item. Não inclui o bloco descritivo de diagnóstico diferencial; não produz total WIQ.'});

const NMQ_FIELDS={y12:'Nos últimos 12 meses, você teve problemas (como dor, formigamento/dormência) nesta região?',impede:'Nos últimos 12 meses, você foi impedido(a) de realizar atividades normais (por exemplo: trabalho, atividades domésticas e de lazer) por causa desse problema nesta região?',care:'Nos últimos 12 meses, você consultou algum profissional da área da saúde (médico, fisioterapeuta) por causa dessa condição nesta região?',y7:'Nos últimos 7 dias, você teve algum problema nesta região?'};
register('nmq',{
 title:'QNSO / NMQ — sintomas por região',type:'nmq',
 intro:'Responda às quatro perguntas para cada região do corpo. Considere os períodos indicados em cada pergunta. O questionário não gera score global nem diagnóstico.',
 items:['Pescoço','Ombros','Parte superior das costas','Cotovelos','Punhos/mãos','Parte inferior das costas','Quadris/coxas','Joelhos','Tornozelos/pés'],
 validateItem:(i,v)=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')==='care,impede,y12,y7'&&Object.keys(NMQ_FIELDS).every(f=>v[f]===null||v[f]===0||v[f]===1),
 isItemComplete:(i,v)=>!!v&&Object.keys(NMQ_FIELDS).every(f=>v[f]===0||v[f]===1),
 complete(a){return a.every((v,i)=>this.isItemComplete(i,v));},
 score:a=>({metrics:[],calculation:{noGlobalScore:true,regions:cloneAnswers(a)},interpretation:'Resultado por região e período, sem soma global.'})
},{version:'NMQ-BR-BarrosAlexandre2003-9x4-v1',licenseStatus:'PUBLISHED_ACADEMIC_CLINICAL_FORM',source:'https://doi.org/10.1016/0003-6870(87)90010-X',brazilSource:'https://doi.org/10.1046/j.1466-7657.2003.00188.x',missing:'Exige quatro respostas explícitas por região; ausências não são convertidas em Não.',note:'Versão brasileira de nove regiões e quatro questões. Não confundir com o agrupamento de sete regiões de Pinheiro et al. (2002).'});

register('chalder',{
 title:'CFQ-11 Brasil — Chalder (bimodal)',type:'likert',
 intro:'Gostaríamos de saber se você tem tido algum problema de cansaço, fraqueza ou falta de energia NO ÚLTIMO MÊS. Se você vem se sentindo cansado há muito tempo, compare seu estado atual com a última vez que se sentiu bem.',
 items:['Você tem problema de cansaço ou fraqueza?','Você precisa descansar mais?','Você se sente sonolento?','Você tem dificuldade para começar suas atividades?','Você sente falta de energia?','Você está com pouca força muscular?','Você se sente fraco?','Você tem dificuldade para se concentrar?','Você troca as palavras sem querer quando está falando?','Você acha difícil encontrar as palavras certas?','Como está sua memória?'],
 optsPerItem:Array.from({length:11},(_,i)=>[5,10].includes(i)?['Melhor que de costume','Como de costume','Pior que de costume','Muito pior que de costume']:['Menos que de costume','Como de costume','Mais que de costume','Muito mais que de costume']),
 score:a=>({metrics:[metric('CFQ-11 — bimodal',sum(a.map(v=>v>=2?1:0)),11,'Maior = mais sintomas de fadiga')],calculation:{recoding:[0,0,1,1],cutoff:4,method:'Bimodal; não é a soma Likert 0–33'},interpretation:sum(a.map(v=>v>=2?1:0))>=4?'≥4/11: rastreio positivo para fadiga substancial no contexto de atenção primária estudado por Cho et al.; não diagnostica síndrome de fadiga crônica.':'<4/11: abaixo do ponto de corte de Cho et al. para atenção primária; não exclui doença.'})
},{version:'CFQ11-BR-Cho2007-bimodal-v1',licenseStatus:'FREE_USE_ACR_REVIEW',source:'https://www.researchgate.net/publication/276206042_Brazilian_Portuguese_Version_of_Chalder_Fatigue_Questionnaire',brazilSource:'https://doi.org/10.1016/j.jpsychores.2006.10.018',missing:'11/11; sem imputação.',note:'Formulário disponibilizado pelo autor Joshua Hyong-Jin Cho. Escore dos 11 itens de fadiga, sem questões complementares de mialgia/duração. Uso gratuito descrito em doi:10.1002/acr.24246; não afirma domínio público.'});
register('comi',{
 title:'COMI lombar — português brasileiro',type:'sections',
 intro:'Problemas de coluna podem levar a dor nas costas e/ou nas pernas e nádegas, assim como distúrbios sensoriais tais como formigamento, pontadas ou dormência nessas regiões. Observe o período indicado: uma semana para dor/função/qualidade de vida e quatro semanas para restrição de atividades. Escalas de dor: 0 = sem dor; 10 = a pior dor que você pode imaginar.',
 data:[
 ['Qual dos seguintes problemas o incomoda mais?',['Dor nas costas','Dor na perna/nádega','Distúrbios sensoriais nas costas, pernas ou nádegas (formigamento, pontadas, dormência)','Nenhuma das acima']],
 ['Quão severa foi a sua dor nas costas na semana passada?',numbers(10)],
 ['Quão severa foi a sua dor na perna na semana passada?',numbers(10)],
 ['Durante a semana passada, quanto o seu problema nas costas interferiu no seu trabalho normal (incluindo trabalho fora de casa e as atividades domésticas)?',['Não interferiu','Um pouco','Moderadamente','Muito','Extremamente']],
 ['Se você tivesse que passar o resto da sua vida com os sintomas que você tem agora, como você se sentiria a respeito?',['Muito satisfeito','Um pouco satisfeito','Nem satisfeito, nem insatisfeito','Um pouco insatisfeito','Muito insatisfeito']],
 ['Por favor, pense sobre a semana passada. Como você avaliaria a sua qualidade de vida?',['Muito boa','Boa','Moderada','Ruim','Muito ruim']],
 ['Durante as últimas quatro semanas, em quantos dias você diminuiu as atividades que você geralmente faz (trabalho, tarefas domésticas, escola, lazer) por causa do seu problema nas costas?',['Nenhum','Entre 1 e 7 dias','Entre 8 e 14 dias','Entre 15 e 21 dias','Mais do que 21 dias']],
 ['Durante as últimas quatro semanas, por quantos dias o seu problema nas costas lhe impediu de fazer algo (trabalho, escola, tarefas domésticas)?',['Nenhum','Entre 1 e 7 dias','Entre 8 e 14 dias','Entre 15 e 21 dias','Mais do que 21 dias']]],
 score:a=>{
  const domains=[Math.max(a[1],a[2]),a[3]*2.5,a[4]*2.5,a[5]*2.5,(a[6]+a[7])*1.25];
  return {metrics:[metric('COMI lombar',sum(domains)/5,10,'Maior = maior impacto dos problemas lombares')],calculation:{domains,denominator:5,pain:'Máximo entre dor nas costas e perna',disability:'Média dos dois itens de restrição, após recodificação 0–10',excluded:[1]},interpretation:'Sem categorias universais de gravidade. Não equivale a incapacidade laboral.'};
 }
},{version:'COMI-back-BR-Damasceno2012-SpineTango-v1',licenseStatus:'EUROSPINE_CLINICAL_DOWNLOAD',source:'https://www.eurospine.org/quality-assurance/spine-tango-registry/faq-and-resources/clinical-forms/',brazilSource:'https://doi.org/10.1007/s00586-011-2100-3',missing:'Todos os sete itens pontuados mais o item descritivo inicial; sem normalização de formulário incompleto.',note:'Formulário de autoavaliação COMI lombar 2012, distribuído pela EUROSPINE para prática clínica. Sete itens pontuados em cinco domínios, mais o item descritivo 1; exclui perguntas pós-tratamento. © MEMdoc 2012.'});

const OREBRO_RANGE=(low,high)=>numbers(10).map((v,i)=>i===0?'0 — '+low:i===10?'10 — '+high:v);
register('orebro',{
 title:'ÖMPSQ-short Brasil — Örebro, 10 itens',type:'sections',
 intro:'Estas perguntas e afirmações se aplicam se você tem queixas ou dores na coluna, ombros ou pescoço. Leia e responda cada questão com cuidado. Responda todas as questões. Observe os períodos e os extremos de cada escala. O questionário deve ser discutido com o profissional, item por item.',
 data:[
 ['Há quanto tempo você vem apresentando essa dor?',['0–1 semanas','2–3 semanas','4–5 semanas','6–7 semanas','8–9 semanas','10–11 semanas','12–23 semanas','24–35 semanas','36–52 semanas','Mais de 52 semanas']],
 ['Como você classificaria a dor que você tem tido durante a última semana?',OREBRO_RANGE('sem dor','pior possível')],
 ['Eu posso realizar trabalho leve por uma hora.',OREBRO_RANGE('não posso realizar por causa da dor','posso realizar, pois a dor não me atrapalha')],
 ['Eu consigo dormir à noite.',OREBRO_RANGE('não posso realizar por causa da dor','posso realizar, pois a dor não me atrapalha')],
 ['Qual o nível de estresse ou ansiedade você sentiu na semana passada?',OREBRO_RANGE('totalmente calmo e relaxado','estressado e ansioso como eu nunca havia me sentido')],
 ['Quanto vem lhe incomodando o fato de estar se sentindo deprimido na semana passada?',OREBRO_RANGE('nem um pouco','extremamente')],
 ['Na sua opinião, qual o risco da sua atual dor se tornar persistente?',OREBRO_RANGE('sem risco','risco muito alto')],
 ['Em sua estimativa, quais são as chances de que você estará apto a trabalhar em três meses?',OREBRO_RANGE('sem chance','chance muito grande')],
 ['Um aumento da dor é um sinal de que eu deveria parar de fazer o que eu estou fazendo até que a dor diminua.',OREBRO_RANGE('discordo completamente','concordo completamente')],
 ['Eu não deveria realizar minhas atividades normais, inclusive trabalhar, com a minha dor atual.',OREBRO_RANGE('discordo completamente','concordo completamente')]],
 score:a=>{
  const recoded=a.map((v,i)=>i===0?v+1:[2,3,7].includes(i)?10-v:v),raw=sum(recoded);
  return {metrics:[metric('ÖMPSQ-short',raw,100,'Maior = maior risco prognóstico estimado',{min:1})],calculation:{recoded,reversedItems:[3,4,8],durationScoring:'Categorias 1–10',cutoff:'>50'},interpretation:(raw>50?'Acima de 50: maior risco estimado.':'De 1 a 50: menor risco estimado.')+' Classificação de triagem, com possibilidade de falsos positivos e negativos; não determina incapacidade ou afastamento individual.'};
 }
},{version:'OMPSQ-short-BR-Fagundes2015-10-v1',licenseStatus:'OWNER_FREE_CLINICAL_COPIES',source:'https://www.oru.se/english/research/research-environments/hs/champ/questionnaires/',brazilSource:'https://doi.org/10.1007/s11136-015-0998-3',missing:'10/10; nenhuma normalização ou imputação.',note:'Fagundes et al., 2015. Formulário brasileiro conferido no apêndice de Silva (UNESP, 2019), p. 74 do PDF: https://repositorio.unesp.br/server/api/core/bitstreams/d07f3ee2-9684-4125-b689-de0a58974141/content . Preserva categorias de duração brasileiras e prognóstico de três meses. Permissão de cópias clínicas: FAQ de Steven Linton/Örebro University. Apresentação eletrônica; respostas individuais sempre disponíveis ao profissional.'});


/* Exigências específicas não afetam os formulários habilitados.
   Habilitar outro instrumento exige registrar sua versão/formulário e testes,
   não apenas alterar uma flag. Não há chave de licença fictícia. */
const INSTRUMENT_REQUIREMENTS={
 odi:['LICENSE_REQUIRED','ODI 2.0 brasileiro, 10 seções','https://eprovide.mapi-trust.org/instruments/oswestry-disability-index','https://pubmed.ncbi.nlm.nih.gov/17304141/','Obter autorização de incorporação eletrônica e a versão brasileira correspondente. Não substituir silenciosamente a versão 2.0 validada pela 2.1b.'],
 ndi:['LICENSE_REQUIRED','NDI brasileiro, 10 itens','https://eprovide.mapi-trust.org/instruments/neck-disability-index','https://doi.org/10.1097/01.brs.0000221989.53069.16','A incorporação em software depende da autorização do titular/MAPI; uso clínico de cópia não autoriza presumir distribuição eletrônica.'],
 quickdash:['LICENSE_REQUIRED','QuickDASH Brasil, 11 itens','https://dash.iwh.on.ca/faq','https://doi.org/10.1590/1413-785220182601179785','O IWH solicita contato para incorporação em prontuário/software. Obter a autorização aplicável; formulário e algoritmo são distintos da versão legada.'],
 whodas:['LICENSE_REQUIRED','WHODAS 2.0, 12 itens; simple scoring','https://www.who.int/classifications/international-classification-of-functioning-disability-and-health/who-disability-assessment-schedule','https://pmc.ncbi.nlm.nih.gov/articles/PMC6001571/','A OMS exige licença para reprodução eletrônica/software. A forma antiga sem o item de concentração não pode ser reutilizada.'],
 pcs:['LICENSE_REQUIRED','BP-PCS, 13 itens','https://www.phenxtoolkit.org/protocols/view/860201','https://doi.org/10.1111/j.1526-4637.2012.01492.x','Protocolo PhenX indica autorização obrigatória via MAPI. Obter a licença e o formulário brasileiro autorizado.'],
 fiqr:['UNAVAILABLE','FIQR Brasil, 21 itens','https://eprovide.mapi-trust.org/instruments/revised-fibromyalgia-impact-questionnaire','https://doi.org/10.1080/09638288.2016.1207106','FIQR é gratuito para uso clínico/acadêmico; a obtenção de traduções é direcionada à MAPI. Não foi obtido o formulário brasileiro autorizado correspondente à validação citada. Não se presume exigência de licença paga.'],
 hoos:['UNAVAILABLE','HOOS completo, 40 itens','https://eprovide.mapi-trust.org/instruments/hip-disability-and-osteoarthritis-outcome-score','https://doi.org/10.1055/s-0039-1691764','Distribuição transferida para MAPI em 2023, com condições atualizadas. Não foi possível acessar o texto dessas condições nem o formulário brasileiro distribuído atualmente; não se afirma aqui exigência comprovada de licença. Os itens abreviados antigos não constituem HOOS.'],
 koos:['LICENSE_REQUIRED','KOOS completo, 42 itens','https://www.koos.nu/faq.html','https://doi.org/10.1007/s00167-022-06911-w','O titular exige permissão para uso, também em versão eletrônica, via MAPI. Obter a tradução brasileira licenciada; não usar redução própria.'],
 psqi:['LICENSE_REQUIRED','PSQI-BR, 19 itens autorrespondidos','https://www.sleep.pitt.edu/psqi','https://doi.org/10.1016/j.sleep.2010.04.020','University of Pittsburgh exige solicitação para qualquer uso; uso clínico/comercial tem condições próprias. Não reutilizar o resumo legado de sete perguntas.'],
 hit6:['LICENSE_REQUIRED','HIT-6 Brasil, 6 itens','https://www.qualitymetric.com/wp-content/uploads/2023/11/QM_HIT-6_Guide_Final.pdf','https://doi.org/10.1111/head.14049','QualityMetric exige licença, inclusive clínica. Obter autorização para apresentação eletrônica do formulário brasileiro.'],
 hads:['LICENSE_REQUIRED','HADS brasileira, 14 itens','https://www.gl-education.com/products/hospital-anxiety-depression-scale/','https://doi.org/10.1590/S0004-282X1995000300004','Formulários protegidos; reprodução exige permissão da GL. Alternativas específicas por item devem vir da versão brasileira autorizada.'],
 ess:['LICENSE_REQUIRED','ESS-BR, 8 itens','https://epworthsleepinessscale.com/licenses/','https://doi.org/10.1590/S1806-37132009000900009','Obter licença da ESS para sua incorporação e reprodução no sistema, nas condições do titular.'],
 mjoa:['UNAVAILABLE','mJOA Brasil — 18 pontos','https://doi.org/10.6061/clinics/2017(02)08','https://doi.org/10.1016/j.wneu.2018.05.173','Versão brasileira avaliada por profissional, com domínios neurológicos. O link de autorresposta não substitui a avaliação clínica; requer fluxo de aplicação pelo examinador.'],
 masq:['UNAVAILABLE','MASQ original: 38 itens, 5 domínios','https://repository.niddk.nih.gov/media/studies/mapp2sps/Forms/MAPPII_MASQ_v1.0.20141109.pdf','https://doi.org/10.1016/j.jbspin.2010.01.005','A estrutura antiga de 30 itens/seis domínios não corresponde ao MASQ. A adaptação multilíngue localizada não estabelece validação psicométrica brasileira; falta uma versão brasileira aplicável documentada.'],
 fss:['UNAVAILABLE','FSS brasileira, 9 itens','https://member.thoracic.org/members/assemblies/assemblies/srn/questionaires/fss.php','https://doi.org/10.1590/S0004-282X2012000700005','As fontes brasileiras localizadas divergem na redação e janela temporal do formulário. O texto exato da validação adotada ainda precisa ser obtido; não se presume restrição de licença para uso clínico gratuito.'],
};
Object.entries(INSTRUMENT_REQUIREMENTS).forEach(([k,[status,version,source,brazilSource,note]])=>{
 if(!CURRENT_VALIDATED_INSTRUMENTS[k])INSTRUMENT_META[k]={status,version,source,brazilSource,note,administrationBlocked:true,licenseStatus:status==='LICENSE_REQUIRED'?'OWNER_AUTHORIZATION_REQUIRED':'NOT_A_LICENSE_BLOCK',minAnswered:null};
});
for(const [alias,target] of Object.entries(ASSIGNMENT_ALIASES))INSTRUMENT_META[alias]={...INSTRUMENT_META[target],status:'UNAVAILABLE',administrationBlocked:true,note:'Nova aplicação integrada em '+target+'. O histórico desta chave permanece separado.'};

const QUESTIONNAIRES={...LEGACY_INSTRUMENTS,...CURRENT_VALIDATED_INSTRUMENTS};

const QORDER = ["odi","ndi","tsk13","quickdash","quickdash_trab","spadi","bctq","whodas","eva","dn4","fabq","pcs","rmdq","mjoa","psfs","wiq","lefs","lysholm","sfi","nmq","ict","fiqr","haq","wpi","sss","hoos","koos","fss","psqi","hit6","fabqpa","comi","hads","phq9","gad7","pcl5","csi","orebro","ess","chalder","sf36","masq"];

/* Autotestes executáveis sem rede. Fixtures não utilizam o próprio algoritmo
   como oráculo. Para executar no navegador: ?devtest=1. */
function testFixture(k,level=0){
 const q=CURRENT_VALIDATED_INSTRUMENTS[k],len=q.type==='sections'?q.data.length:q.items.length;
 if(k==='ict')return level===0?[2,0,0,0,{entries:Array(51).fill(2),details:Object.fromEntries(WAI_DETAILS.map(i=>[i,'Informado']))},[5],4,0,0,0,0]:level===2?[2,10,4,4,{entries:Array(51).fill(0),details:{}},[0],0,2,4,4,4]:[1,7,3,2,{entries:[2,...Array(50).fill(0)],details:{}},[1],1,1,2,2,2];
 if(k==='psfs')return Array.from({length:3},(_,i)=>({activity:'Atividade '+(i+1),score:level*5,skipped:false}));
 if(k==='nmq')return Array.from({length:9},()=>({y12:level===0?0:1,impede:level===0?0:1,care:level===0?0:1,y7:level===0?0:1}));
 return Array.from({length:len},(_,i)=>{
  const max=q.type==='sections'?q.data[i][1].length-1:q.type==='likert'?(q.optsPerItem?q.optsPerItem[i]:q.opts).length-1:q.type==='yesno'?1:10;
  return level===0?0:level===2?max:Math.floor(max/2);
 });
}
function runSelfTests(){
 let count=0;const failures=[];
 const check=(name,value)=>{count++;if(!value)failures.push(name);};
 const near=(a,b)=>Math.abs(a-b)<1e-9;
 const values=(k,a)=>validateAndScore(k,a).metrics?.map(m=>m.value);
 const expected={orebro:[[31],[50],[70]],
  sfi:[[100],[50],[0]],fabq:[[0,0],[12,21],[24,42]],rmdq:[[0],[0],[24]],eva:[[0,0,0,0],[5,5,5,5],[10,10,10,10]],phq9:[[0],[9],[27]],whodas:[[12],[36],[60]],bctq:[[1,1],[3,3],[5,5]],lysholm:[[100],[57],[0]],pcl5:[[0],[40],[80]],haq:[[0],[1],[3]],odi:[[0],[40],[100]],quickdash:[[0],[50],[100]],quickdash_trab:[[0],[50],[100]],fiqr:[[0,0,0,0],[15,10,25,50],[30,20,50,100]],spadi:[[0,0,0],[50,50,50],[100,100,100]],gad7:[[0],[7],[21]],
  psfs:[[0,0,0,0],[5,5,5,5],[10,10,10,10]],lefs:[[0],[40],[80]],ict:[[7],[35],[49]],csi:[[0],[50],[100]],
  tsk13:[[13],[26],[52]],dn4:[[0],[0],[7]],wiq:[[100,100,100],[50,50,50],[0,0,0]],chalder:[[0],[0],[11]],comi:[[0],[5],[10]],
  sf36:[[0,0,0,50,40,50,100,60],[50,0,0,50,48,50,55,50],[100,100,100,50,60,50,0,40]]
 };
 for(const k of Object.keys(CURRENT_VALIDATED_INSTRUMENTS)){
  const q=CURRENT_VALIDATED_INSTRUMENTS[k];
  check(k+' administrável',canAdministerInstrument(k));
  for(const l of [0,1,2]){
   const a=testFixture(k,l),copy=JSON.stringify(a),r=validateAndScore(k,a);
   check(k+' fixture '+l,r.status==='VALID_OFFICIAL');
   check(k+' entrada preservada '+l,JSON.stringify(a)===copy);
   check(k+' versão '+l,r.instrumentVersion===metaOf(k).version&&r.scoringVersion===SCORING_VERSION);
   check(k+' relatório '+l,effectiveStatus(k,r)==='VALID_OFFICIAL'&&responseLines(k,r).length>3);
   if(expected[k])check(k+' cálculo conhecido '+l,r.metrics.length===expected[k][l].length&&r.metrics.every((m,i)=>near(m.value,expected[k][l][i])));
   for(const m of r.metrics)check(k+' finito/direção '+l,Number.isFinite(m.value)&&m.value>=0&&m.value<=m.max&&!!m.direction);
  }
  const a=testFixture(k,1);
  check(k+' histórico sem versão',effectiveStatus(k,{rawAnswers:a})==='LEGACY_INVALID');
  check(k+' histórico outra versão',effectiveStatus(k,{...validateAndScore(k,a),instrumentVersion:'old'})==='LEGACY_INVALID');
  check(k+' comprimento',validateAndScore(k,a.slice(1)).status==='INVALID_INPUT');
  for(let i=0;i<a.length;i++){
   for(const value of [-1,999,1.2,'0',{},[],true,undefined]){
    const bad=cloneAnswers(a);bad[i]=value;
    if(k==='ict'&&i===5&&Array.isArray(value)&&!value.length)continue;
    check(k+' inválido '+i+' '+JSON.stringify(value),validateAndScore(k,bad).status==='INVALID_INPUT');
   }
   const missing=cloneAnswers(a);missing[i]=null;const r=validateAndScore(k,missing);
   if(k==='sf36'||k==='whodas'||k==='bctq'||k==='quickdash'||k==='odi')check(k+' missing permitido '+i,r.status==='VALID_OFFICIAL');
   else check(k+' missing proibido '+i,r.status==='INCOMPLETE'&&!r.metrics);
  }
  const empty=Array(a.length).fill(null);check(k+' vazio',validateAndScore(k,empty).status==='INCOMPLETE');
  const na=cloneAnswers(a);na[0]='NA';check(k+' NA',validateAndScore(k,na).status===(q.answerPolicy.allowNA?'VALID_OFFICIAL':'INVALID_INPUT'));
  const r=validateAndScore(k,a);r.metrics=[{name:'injetado',value:999,max:999}];check(k+' score adulterado',effectiveStatus(k,r)==='INVALID_INPUT');
 }

 {let w=testFixture('whodas',2);w[0]=null;const r=validateAndScore('whodas',w);check('WHODAS 1 faltante imputado pela média',r.status==='VALID_OFFICIAL'&&near(r.metrics[0].value,60));
  w[1]=null;check('WHODAS 2 faltantes sem escore',validateAndScore('whodas',w).status==='INCOMPLETE');
  let m=testFixture('whodas',0);m[0]=null;m[1]=4;const r2=validateAndScore('whodas',m);check('WHODAS imputação média exata',near(r2.metrics[0].value,(10+5)+(15/11)));}
 {const fake={name:'Teste',created_at:new Date().toISOString(),responses:{[CUSTOM_KEY]:{questions:['Pergunta A?','Pergunta B?'],answers:['Resposta A','Resposta B'],answeredAt:new Date().toISOString()}}};
  check('Perguntas: não entram como questionário',instrumentEntries(fake.responses).length===0);
  const txt=buildReportText(fake); check('Perguntas: aparecem no relatório',txt.includes('Pergunta B?')&&txt.includes('Resposta B'));
  check('Perguntas: aparecem no painel',customHtml(fake).includes('Resposta A'));}
 {const com=k=>({...validateAndScore(k,testFixture(k,1)),help:helpShown(k)}), sem=validateAndScore('rmdq',testFixture('rmdq',1));
  const p={name:'T',created_at:new Date().toISOString(),responses:{odi:com('odi'),whodas:com('whodas'),psfs:com('psfs'),rmdq:sem}}, n=helpNote(p), txt=buildReportText(p);
  check('Explicações: a frase cita só quem tem registro',n.frase.includes('ODI (em ')&&n.frase.includes('WHODAS 2.0 (nas 12 perguntas)')&&!/RMDQ|PSFS/.test(n.frase));
  check('Explicações: sem registro fica separado',n.sem.includes('RMDQ (respondido em ')&&!n.sem.includes('PSFS'));
  check('Explicações: aparecem no relatório e no painel',txt.includes(n.frase)&&txt.includes(n.sem)&&txt.includes('Explicações na tela: perguntas ')&&txt.includes('Explicações na tela: todas as perguntas (textos de '+ITEM_HELP_DATE+')')&&helpNoteHtml(p).includes('WHODAS'));
  check('Explicações: resposta antiga não gera frase',helpNote({responses:{rmdq:sem}})===null&&!buildReportText({name:'T',created_at:p.created_at,responses:{rmdq:sem}}).includes('EXPLICA'));
  check('Explicações: registro estragado não gera frase',helpNote({responses:{odi:{...com('odi'),help:{version:'<b>',items:['<b>',0,99,null,1.5]}}}})===null);
  check('Explicações: o registro não muda a validade da nota',effectiveStatus('odi',com('odi'))==='VALID_OFFICIAL');}
 {const f=ifbrEmpty(); f.own=Array(41).fill(100); let s=ifbrSummary(f);
  check('IFBr: máximo 4100',s.own.total===4100); check('IFBr: projeção 8200 insuficiente',s.projection===8200&&s.projectionClass.startsWith('Pontuação insuficiente'));
  f.own=Array(41).fill(25); s=ifbrSummary(f); check('IFBr: mínimo 1025, projeção grave',s.own.total===1025&&s.projectionClass.startsWith('Deficiência grave'));
  check('IFBr: faixas oficiais',ifbrClassify(5739).startsWith('Deficiência grave')&&ifbrClassify(5740).startsWith('Deficiência moderada')&&ifbrClassify(6354).startsWith('Deficiência moderada')&&ifbrClassify(6355).startsWith('Deficiência leve')&&ifbrClassify(7584).startsWith('Deficiência leve')&&ifbrClassify(7585).startsWith('Pontuação insuficiente'));
  const g=ifbrEmpty(); g.own=Array(41).fill(100); const mob=IFBR_ACTS.map((a,i)=>a.d===3?i:-1).filter(i=>i>=0), cui=IFBR_ACTS.map((a,i)=>a.d===4?i:-1).filter(i=>i>=0);
  g.own[mob[0]]=50; g.own[cui[0]]=75; g.types={motora:true}; g.emb={motora:true};
  let r=ifbrApply(g.own,g); check('IFBr Fuzzy motora: Mobilidade toda vira 50',mob.every(i=>r.adjusted[i]===50)); check('IFBr Fuzzy motora: Cuidados todo vira 75',cui.every(i=>r.adjusted[i]===75)); check('IFBr Fuzzy: total recalculado',r.total===4100-50-25-7*50-7*25);
  g.emb={motora:false}; r=ifbrApply(g.own,g); check('IFBr: sem questão emblemática, sem Fuzzy',r.total===4100-50-25&&!r.applied.length);
  g.ss=g.own.slice(); g.mp=g.own.slice(); g.mp[0]=75; s=ifbrSummary(g); check('IFBr: divergência detectada',s.divergences.length===1&&s.inss===(4100-75)*2-25);
  const txt=buildReportText({name:'T',created_at:new Date().toISOString(),responses:{},ifbr:g}); check('IFBr: aparece no relatório',txt.includes('IFBr-A')&&txt.includes('Divergências'));}

 {// Simula a ida e volta pelo Supabase (jsonb reordena as chaves dos objetos)
  const shuffle=v=>Array.isArray(v)?v.map(shuffle):(v&&typeof v==='object')?Object.fromEntries(Object.keys(v).reverse().map(k=>[k,shuffle(v[k])])):v;
  for(const k of Object.keys(CURRENT_VALIDATED_INSTRUMENTS)){ const r=validateAndScore(k,testFixture(k,1)); if(r.status!=='VALID_OFFICIAL') continue; const back=JSON.parse(JSON.stringify(shuffle(r))); check(k+' continua válido após gravar no banco',effectiveStatus(k,back)==='VALID_OFFICIAL'); }
  const r=validateAndScore('eva',[7,6,9,9]); const bad=JSON.parse(JSON.stringify(r)); bad.metrics[0].value=1; check('nota adulterada continua sendo detectada',effectiveStatus('eva',bad)==='INVALID_INPUT');}

 {const saveState={...state}; state.assignedKeys=['rmdq','lysholm']; state.responsesLocal={rmdq:{x:1},[CUSTOM_KEY]:{questions:['A?'],answers:[],answeredAt:null}};
  let p=progressInfo(); check('Progresso: total inclui perguntas',p.total===3&&p.done===1&&p.remaining===2);
  check('Progresso: próximo é o questionário pendente',nextStep().key==='lysholm');
  check('Progresso: frase de contexto',aboutPhrase('lysholm').startsWith('perguntas sobre'));
  check('Progresso: incentivo para 2 restantes',encouragement(p).includes('Faltam só 2'));
  state.responsesLocal.lysholm={x:1}; check('Progresso: depois vêm as perguntas',nextStep().type==='custom'&&encouragement(progressInfo()).includes('Falta só mais um'));
  Object.assign(state,saveState);}

 {const mk=(k,a,sec)=>{const r=validateAndScore(k,a); if(sec) r.timing={startedAt:'x',seconds:sec}; return JSON.parse(JSON.stringify(r));};
  const lefs=Array(20).fill(2); lefs[12]=4; lefs[11]=4; const rm=Array(24).fill(0); rm[23]=1; rm[12]=1;
  const nmq=testFixture('nmq',0); const nmqR=mk('nmq',nmq);
  check('Coerência: fixture NMQ válida',nmqR.status==='VALID_OFFICIAL');
  const p={responses:{eva:mk('eva',[8,5,6,9]),lefs:mk('lefs',lefs),lysholm:mk('lysholm',[0,0,0,0,3,0,3,0]),rmdq:mk('rmdq',rm,30),nmq:nmqR,psfs:mk('psfs',[{activity:'Subir escada',score:9,skipped:false},{activity:'Cozinhar',score:3,skipped:false},{activity:'Varrer',score:4,skipped:false}])}};
  const T=consistencyFlags(p).map(x=>x.titulo).join(' | ');
  const sem=nmq.every(r=>r&&r.y12===0);
  ['Dor em repouso maior','Subir escadas','fica na cama','quase normal no PSFS','muito rápido'].forEach(s=>check('Coerência detecta: '+s,T.includes(s)));
  if(sem){ check('Coerência detecta: lombar sem mapa',T.includes('Dor lombar quase o tempo todo')); check('Coerência detecta: joelho sem mapa',T.includes('Dor marcada no joelho')); }
  check('Coerência: paciente coerente sem alerta',consistencyFlags({responses:{eva:mk('eva',[3,7,2,8])}}).length===0);
  check('Coerência: respostas de versão antiga são ignoradas',consistencyFlags({responses:{eva:{rawAnswers:[9,1,9,1],status:'VALID_OFFICIAL'}}}).length===0);}
 let a=Array(36).fill(null);[3,13,17,23,24,20,21,1].forEach(n=>a[n-1]=0);
 check('RAND um item em cada domínio',validateAndScore('sf36',a).status==='VALID_OFFICIAL');a[2]=null;check('RAND domínio vazio',validateAndScore('sf36',a).status==='INCOMPLETE');
 a=testFixture('fabq',0);[0,7,12,13,15].forEach(i=>a[i]=6);check('FABQ exclusões',values('fabq',a).every(v=>v===0));
 a=testFixture('dn4');a[0]=a[1]=a[2]=1;check('DN4 corte 3',validateAndScore('dn4',a).interpretation.startsWith('Resultado sugestivo'));a[2]=0;check('DN4 abaixo corte',validateAndScore('dn4',a).interpretation.startsWith('Abaixo'));
 a=testFixture('chalder');a.fill(1);check('Chalder bimodal normal',values('chalder',a)[0]===0);a.fill(2);check('Chalder bimodal sintomático',values('chalder',a)[0]===11);
 a=testFixture('ict',1);a[0]=0;check('ICT ponderação mental 34',values('ict',a)[0]===34);a[0]=2;check('ICT mista 34',values('ict',a)[0]===34);
 for(let n=0;n<7;n++){a=testFixture('ict',2);a[4].entries.fill(0);for(let i=0;i<n;i++){a[4].entries[i]=2;if(WAI_DETAILS.includes(i))a[4].details[i]='Local';}check('ICT doenças '+n,validateAndScore('ict',a).calculation.diseasePoints===[7,5,4,3,2,1,1][n]);}
 a=testFixture('ict',2);a[4].entries.fill(1);WAI_DETAILS.forEach(i=>a[4].details[i]='Local');check('ICT opinião não é diagnóstico',validateAndScore('ict',a).calculation.diagnosedDiseases===0);
 a=testFixture('ict',2);a[5]=[0,5];check('ICT múltiplas usa pior',validateAndScore('ict',a).calculation.impairment===1);
 a=testFixture('wiq');a.fill(4);a[6]=0;check('WIQ peso distância',near(values('wiq',a)[0],6000/14080*100));
 a=testFixture('comi');a[1]=2;a[2]=8;check('COMI máximo dor',near(values('comi',a)[0],1.6));
 const old={instrumentVersion:'old',rawAnswers:[3],raw:40,pct:80},snapshot=JSON.stringify(old);
 const report=buildReportText({name:'Teste',created_at:'2020-01-01',responses:{ict:old}});
 check('histórico sem cálculo',report.includes('Histórico incompatível')&&!report.includes('40/49')&&JSON.stringify(old)===snapshot);
 check('aliases só atribuição',activeKeys(['fabqpa','fabq','sss','wpi']).join(',')==='fabq,wpi');

 a=[0,0,2,2,2,2,2,2,2,2,2,2,1,1,1,1,1,1,1,0,0,0,0,5,5,0,0,5,5,0,5,4,4,0,4,0];
 check('RAND máximo em todos os domínios',values('sf36',a).every(v=>v===100));
 a=[4,4,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,4,5,4,5,0,0,5,5,0,0,5,0,0,0,4,0,4];
 check('RAND mínimo em todos os domínios',values('sf36',a).every(v=>v===0));
 a=Array(24).fill(0).map((v,i)=>i%2);check('RMDQ intermediário 12',values('rmdq',a)[0]===12);
 a=Array(20).fill(0);a[0]=4;a[1]=2;check('LEFS 6/80 sem inversão',values('lefs',a)[0]===6);
 a=testFixture('wpi',0);check('WPI/SSS mínimos',values('wpi',a).join(',')==='0,0');
 a=testFixture('wpi',2);check('WPI/SSS máximos',values('wpi',a).join(',')==='19,12');
 check('FSQ condições completas',validateAndScore('wpi',a).interpretation.includes('2016 atendidos'));
 a[25]=0;check('FSQ duração obrigatória',validateAndScore('wpi',a).interpretation.includes('não atendidos'));
 a=testFixture('wpi',0);[1,5,8,11].forEach(i=>a[i]=1);a[19]=a[20]=a[21]=3;a[25]=1;
 check('FSQ WPI4 SSS9 quatro regiões',validateAndScore('wpi',a).interpretation.includes('2016 atendidos'));
 a[21]=2;check('FSQ WPI4 SSS8 não atende',validateAndScore('wpi',a).interpretation.includes('não atendidos'));
 a=testFixture('wpi',0);[0,1,2,3,4,5,6].forEach(i=>a[i]=1);a[19]=3;a[20]=2;a[25]=1;
 check('FSQ WPI7 SSS5 sem distribuição não atende',validateAndScore('wpi',a).interpretation.includes('não atendidos'));
 check('NMQ nunca soma regiões',validateAndScore('nmq',testFixture('nmq',2)).metrics.length===0);


 a=[0,0,10,10,0,0,0,10,0,0];check('Örebro mínimo 1',values('orebro',a)[0]===1);
 a=[9,10,0,0,10,10,10,0,10,10];check('Örebro máximo 100',values('orebro',a)[0]===100);
 a=[4,5,5,5,5,5,5,5,5,5];check('Örebro corte 50',validateAndScore('orebro',a).interpretation.startsWith('De 1 a 50'));
 a[1]=6;check('Örebro corte 51',validateAndScore('orebro',a).interpretation.startsWith('Acima de 50'));
 const result={count,failed:failures.length,failures};
 if(failures.length)throw new Error('Autotestes: '+failures.join(' | '));
 return result;
}

/* ---------- Supabase data layer ---------- */
function newUuid(){
 if(window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
 // fallback simples caso o navegador não suporte crypto.randomUUID
 return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c=>{
  const r = Math.random()*16|0, v = c==='x'?r:(r&0x3|0x8); return v.toString(16);
 });
}
async function dbCreatePatient(name, phone){
 const id = newUuid();
 const {error} = await supabase.from('submissions').insert({id, name, phone, responses:{}});
 if(error){ alert('Erro ao criar registro: '+error.message); throw error; }
 return id;
}
async function dbSaveResponses(id, responses){
 for(const [k,r] of Object.entries(responses)){
  if(!canAdministerInstrument(k)) throw new Error(BLOCKED_MESSAGE);
  if(effectiveStatus(k,r)==='LEGACY_INVALID') throw new Error('Histórico não pode ser sobrescrito por esta rotina.');
  const checked=validateAndScore(k,r.rawAnswers);
  if(checked.status!=='VALID_OFFICIAL') throw new Error('INVALID_INPUT: '+answerErrors(k,r.rawAnswers).join('; '));
  if(state.responsesLocal[k] && effectiveStatus(k,state.responsesLocal[k])==='LEGACY_INVALID') throw new Error('Histórico não pode ser sobrescrito. Gere uma nova atribuição.');
  responses[k]=(r.timing&&Number.isFinite(r.timing.seconds))?{...checked,timing:{startedAt:String(r.timing.startedAt||''),seconds:r.timing.seconds}}:checked;
  if(r.help) responses[k]={...responses[k],help:r.help};
 }
 const persisted={...state.responsesLocal,...responses};
 const {data, error} = await supabase.rpc('save_submission_responses', {p_id:id, p_responses:persisted});
 if(error){ alert('Erro ao salvar: '+error.message); throw error; }
 if(data === 0) throw new Error('Nenhum registro atualizado; as respostas não foram confirmadas pelo servidor.');
}
async function dbListAll(){
 const {data, error} = await supabase.from('submissions').select('*').order('created_at', {ascending:false});
 if(error){ alert('Erro ao carregar pacientes: '+error.message); return []; }
 return data;
}
async function dbDelete(id){
 const {error} = await supabase.from('submissions').delete().eq('id', id);
 if(error){ alert('Erro ao excluir: '+error.message); }
}
async function authLogin(email, password){
 const {error} = await supabase.auth.signInWithPassword({email, password});
 return error ? error.message : null;
}
async function authLogout(){ await supabase.auth.signOut(); }
async function authCurrentUser(){
 const {data} = await supabase.auth.getUser();
 return data ? data.user : null;
}

async function dbCreateAssignment(name, phone, assignedKeys, customQuestions){
 if(Array.isArray(assignedKeys)) assignedKeys=[...new Set(assignedKeys.map(k=>ASSIGNMENT_ALIASES[k]||k))];
 customQuestions=(customQuestions||[]).map(s=>String(s).trim()).filter(Boolean).slice(0,40);
 if(!Array.isArray(assignedKeys) || assignedKeys.some(k=>!canAdministerInstrument(k))) throw new Error(BLOCKED_MESSAGE);
 if(!assignedKeys.length && !customQuestions.length) throw new Error('Selecione ao menos um questionário ou escreva ao menos uma pergunta.');
 const id = newUuid();
 const responses = customQuestions.length ? {[CUSTOM_KEY]:{questions:customQuestions,answers:[],answeredAt:null}} : {};
 const {error} = await supabase.from('submissions').insert({id, name, phone, responses, assigned:assignedKeys});
 if(error){ alert('Erro ao gerar link: '+error.message); throw error; }
 return id;
}
async function dbGetAssignment(id){
 const {data, error} = await supabase.rpc('get_assignment', {p_id:id});
 if(error || !data || !data.length) return null;
 return data[0];
}
async function dbAddSlot(slotTimeISO, duration){
 const {error} = await supabase.from('availability_slots').insert({slot_time:slotTimeISO, duration_minutes:duration});
 if(error){ alert('Erro ao adicionar horário: '+error.message); throw error; }
}
async function dbAddSlotsBulk(rows){
 if(!rows.length) return;
 const {error} = await supabase.from('availability_slots').insert(rows);
 if(error){ alert('Erro ao gerar horários: '+error.message); throw error; }
}
// Janelas fixas de atendimento do Gabriel: 08h30–12h00 e 19h00–22h00, em blocos de 10 min.
const AVAILABILITY_WINDOWS = [ {startH:8,startM:30,endH:12,endM:0}, {startH:19,startM:0,endH:22,endM:0} ];
function generateSlotsForDate(dateStr){
 const slots = [];
 AVAILABILITY_WINDOWS.forEach(w=>{
  let cur = new Date(dateStr+'T00:00:00');
  cur.setHours(w.startH, w.startM, 0, 0);
  const end = new Date(dateStr+'T00:00:00');
  end.setHours(w.endH, w.endM, 0, 0);
  while(cur < end){
   slots.push(new Date(cur));
   cur = new Date(cur.getTime() + 10*60000);
  }
 });
 return slots;
}
async function dbListSlots(){
 const {data, error} = await supabase.from('availability_slots').select('*').order('slot_time',{ascending:true});
 if(error){ return []; }
 return data;
}
async function dbDeleteSlot(id){
 const {error} = await supabase.from('availability_slots').delete().eq('id', id);
 if(error){ alert('Erro ao excluir horário: '+error.message); }
}
async function dbGetAvailableSlots(){
 const {data, error} = await supabase.rpc('get_available_slots');
 if(error){ return []; }
 return data || [];
}
async function dbBookSlot(id, name, phone){
 const {data, error} = await supabase.rpc('book_slot', {p_id:id, p_name:name, p_phone:phone});
 if(error){ alert('Erro ao agendar: '+error.message); return 0; }
 return data;
}

/* ---------- App state ---------- */
let state = { view:'landing', patientId:null, patientName:'', responsesLocal:{}, qKey:null, qIndex:0, qAnswers:[], patients:[], openPatient:null, authError:'', openDetails:{}, slots:[], scheduleStep:null, scheduleSlots:[], selectedSlotId:null };
let justDoneTimer = null;
const app = document.getElementById('app');
/* ---------- Visual: vidro líquido sobre off-white ----------
   Só aparência: as perguntas, as opções e as contas ficam nos blocos acima e não dependem de nada daqui. */
const ICONES={
 certo:'<path d="M5 12.6l4.6 4.6L19 7.4"/>',
 seta:'<path d="M9.2 5.6l6.4 6.4-6.4 6.4"/>',
 alerta:'<path d="M12 4L2.8 19.6a1 1 0 0 0 .9 1.4h16.6a1 1 0 0 0 .9-1.4z"/><path d="M12 10v4.4"/><path d="M12 17.5v.1"/>',
 info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v5.4"/><path d="M12 7.5v.1"/>',
 lapis:'<path d="M4 20l1-4.3L16.4 4.3a1.7 1.7 0 0 1 2.4 0l.9.9a1.7 1.7 0 0 1 0 2.4L8.3 19z"/>',
 dica:'<path d="M9 17.5h6"/><path d="M10 20.5h4"/><path d="M12 3.5a6 6 0 0 0-3.6 10.8c.6.5.9 1 .9 1.7h5.4c0-.7.3-1.2.9-1.7A6 6 0 0 0 12 3.5z"/>',
 lupa:'<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.4 4.4"/>',
 copiar:'<rect x="8.5" y="8.5" width="11" height="11" rx="2.6"/><path d="M15.5 5.5h-8a3 3 0 0 0-3 3v8"/>',
 baixar:'<path d="M12 4v11"/><path d="M7 10.4l5 5 5-5"/><path d="M5 20h14"/>',
 girar:'<path d="M19.6 12a7.6 7.6 0 1 1-2.3-5.4"/><path d="M19.8 3.6v4.6h-4.6"/>',
 link:'<path d="M10 13.6a4 4 0 0 0 5.8.3l3-3a4 4 0 0 0-5.7-5.7l-1.4 1.4"/><path d="M14 10.4a4 4 0 0 0-5.8-.3l-3 3a4 4 0 0 0 5.7 5.7l1.4-1.4"/>',
 agenda:'<rect x="3.8" y="5.2" width="16.4" height="15" rx="3"/><path d="M3.8 10.2h16.4"/><path d="M8.2 3v4"/><path d="M15.8 3v4"/>',
 ficha:'<path d="M6.5 3.5h7.6L19 8.4v10.1a2 2 0 0 1-2 2H6.5a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2z"/><path d="M14 3.8v4.8h4.8"/><path d="M8.2 13h7.6"/><path d="M8.2 16.6h5"/>'
};
function ico(n){ return '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true" focusable="false">'+ICONES[n]+'</svg>'; }
function letraGrande(){ return !!document.documentElement?.classList?.contains('letra-g'); }
function botaoLetra(){ const g=letraGrande(); return `<button type="button" class="btn-letra" data-letra aria-pressed="${g}" aria-label="${g?'Voltar a letra ao normal':'Aumentar a letra'}"><span aria-hidden="true">A<small>A</small></span>Letra</button>`; }
/* Topo de vidro: título, linha de apoio, um botão opcional e, nas perguntas, o tubo de progresso. */
function topo(titulo, apoio, {acao='', pct=null}={}){
 return `<header class="topbar${acao?' com-acao':''}"><div class="topo-linha">
   <img class="topo-simbolo" src="marca-simbolo.svg" alt="" width="30" height="33">
   <div class="brand"><strong${titulo==='Gabriel dos Santos'?' class="nome"':''}>${titulo}</strong><small>${apoio}</small></div>${acao}${botaoLetra()}
  </div>${pct===null?'':tubo(pct,'pergunta')}</header>`;
}
/* Barra de baixo: o botão de seguir fica sempre no mesmo lugar. */
function barra(botoes,{dica='',erro=''}={}){ return `<div class="nevoa" aria-hidden="true"></div><div class="barra">${erro}${dica?`<p class="barra-dica">${dica}</p>`:''}<div class="navrow">${botoes}</div></div>`; }
const TUBO_ANTES={};
function tubo(pct, nome){ const de=TUBO_ANTES[nome]??pct; TUBO_ANTES[nome]=pct; return `<div class="tubo" role="progressbar" aria-label="Quanto você já respondeu" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i style="--de:${de}%;--p:${pct}%"></i></div>`; }

let telaAtual='', toque=null, leuTudo=false;
const semMovimento=()=>!!(window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches);
function render(){
 if(['instructions','wizard'].includes(state.view) && !canAdministerInstrument(state.qKey)){ alert(BLOCKED_MESSAGE); state.view='list'; }
 const tela=[state.view,state.qKey,state.qIndex,state.customIdx,state.scheduleStep].join('|'), nova=tela!==telaAtual;
 const volta=nova?null:guardaPosicao();
 app.classList?.toggle('entra',nova); app.classList?.toggle('amplo',state.view==='dashboard');
 app.innerHTML = views[state.view](); bind();
 telaAtual=tela;
 if(!nova){ devolvePosicao(volta); mostraGota(); mostraAviso(); return; }
 leuTudo=false; window.scrollTo&&window.scrollTo(0,0); ajustaLeitura();
}
/* A tela é redesenhada a cada toque: cursor, foco do teclado, listas roladas e gavetas abertas voltam para onde estavam. */
function guardaPosicao(){
 const f=document.activeElement, todos=s=>app.querySelectorAll?[...app.querySelectorAll(s)]:[];
 return { foco:f&&f!==document.body&&f.dataset?{id:f.id,val:f.dataset.val,campo:f.dataset.field,a:f.selectionStart,b:f.selectionEnd}:null,
  rolagem:todos('[data-rola]').map(e=>[e.dataset.rola,e.scrollTop]), gavetas:todos('details[id]:not(#introQ)').filter(d=>d.open).map(d=>d.id) };
}
function devolvePosicao(v){
 v.gavetas.forEach(id=>{ const d=document.getElementById(id); if(d) d.open=true; });
 v.rolagem.forEach(([n,y])=>{ const e=app.querySelector('[data-rola="'+n+'"]'); if(e) e.scrollTop=y; });
 const g=v.foco; if(!g) return;
 const el=g.id?document.getElementById(g.id):g.val!==undefined?[...app.querySelectorAll('.opt')].find(o=>o.dataset.val===g.val&&o.dataset.field===g.campo):null;
 if(!el||!el.focus) return;
 el.focus({preventScroll:true}); try{ if(typeof g.a==='number') el.setSelectionRange(g.a,g.b); }catch(e){}
}
/* Aviso que apareceu fora da vista (ex.: "Confirme, por favor") sobe para cima da barra de baixo. */
function mostraAviso(){ const a=app.querySelector&&app.querySelector('.mostrar'); if(a&&a.scrollIntoView) a.scrollIntoView({block:'nearest',behavior:semMovimento()?'auto':'smooth'}); }
/* Orientações compridas: o botão de baixo primeiro desce o texto e só no fim vira "Entendi, começar". */
function ajustaLeitura(){
 const b=document.getElementById('startQBtn'), d=document.documentElement; if(!b||!d||state.view!=='instructions') return;
 if(window.innerHeight+window.scrollY>=d.scrollHeight-48) leuTudo=true;
 const t=leuTudo?'Entendi, começar':'Continuar lendo'; if(b.textContent!==t) b.textContent=t;
}
/* A cor da resposta escolhida se espalha a partir do dedo, como uma gota. */
function mostraGota(){
 const t=toque; toque=null; if(!t||Date.now()-t.t>900) return;
 const o=[...app.querySelectorAll('.opt.selected')].find(x=>x.dataset.val===t.v&&x.dataset.field===t.f); if(!o) return;
 o.style.setProperty('--x',t.x+'px'); o.style.setProperty('--y',t.y+'px'); o.classList.add('gota');
}
function mudaLetra(grande){
 document.documentElement?.classList?.toggle('letra-g',grande);
 try{ localStorage.setItem('letra-grande',grande?'1':'0'); }catch(e){}
 const b=app.querySelector&&app.querySelector('[data-letra]'); if(b) b.outerHTML=botaoLetra();
}
try{ if(localStorage.getItem('letra-grande')==='1') document.documentElement.classList.add('letra-g'); }catch(e){}
app.addEventListener?.('pointerdown',e=>{ const o=e.target.closest?.('.opt'); if(!o){ toque=null; return; } const r=o.getBoundingClientRect(); toque={v:o.dataset.val,f:o.dataset.field,x:Math.round(e.clientX-r.left),y:Math.round(e.clientY-r.top),t:Date.now()}; });
app.addEventListener?.('click',e=>{
 if(e.target.closest?.('[data-letra]')) return mudaLetra(!letraGrande());
 const s=e.target.closest?.('#introQ > summary'); if(s) state.introVer={k:state.qKey,aberta:!s.parentNode.open};
});
app.addEventListener?.('click',e=>{ if(leuTudo||!e.target.closest?.('#startQBtn')) return; e.stopPropagation(); window.scrollBy({top:Math.round(window.innerHeight*.55),behavior:semMovimento()?'auto':'smooth'}); },true);
window.addEventListener?.('scroll',ajustaLeitura,{passive:true}); window.addEventListener?.('resize',ajustaLeitura);

/* ---------- Views ---------- */
/* ===== Progresso e incentivo para o paciente terminar ===== */
const ABOUT_FALLBACK={sfi:'Sobre a sua coluna inteira (pescoço, meio e parte de baixo das costas).',fabq:'Sobre o que você pensa sobre a dor, o trabalho e a atividade física.',rmdq:'Sobre a parte de baixo das suas costas (lombar).',eva:'Sobre a intensidade da sua dor.',psfs:'Sobre atividades do dia a dia que você mesmo escolhe.',wpi:'Sobre em quais partes do corpo você sente dor.',lefs:'Sobre as suas pernas (quadril, joelho, tornozelo e caminhada).',sf36:'Sobre a sua saúde e qualidade de vida em geral.',ict:'Sobre a sua capacidade de trabalhar.',csi:'Sobre sintomas físicos e emocionais do dia a dia.',tsk13:'Sobre o medo de se movimentar.',dn4:'Sobre como é a sensação da sua dor.',wiq:'Sobre a sua capacidade de caminhar e subir escadas.',nmq:'Sobre dor em diferentes partes do corpo.',chalder:'Sobre o seu cansaço, no corpo e na cabeça.',comi:'Sobre a sua coluna, de forma resumida.',orebro:'Sobre a sua dor e o que você espera do futuro.'};
function aboutOf(k){ const q=QUESTIONNAIRES[k]; const a=q&&q.about; return (a&&a!==q.title)?a:(ABOUT_FALLBACK[k]||a||(q?q.title:'')); }
function aboutPhrase(k){ const a=aboutOf(k).replace(/\.$/,''); return /^Sobre /i.test(a) ? 'perguntas '+a.charAt(0).toLowerCase()+a.slice(1) : a; }
function qItemCount(k){ const q=QUESTIONNAIRES[k]; return q?(q.type==='sections'?q.data.length:q.items.length):0; }
function progressInfo(){
 const keys=activeKeys(state.assignedKeys);
 const c=state.responsesLocal&&state.responsesLocal[CUSTOM_KEY];
 const hasCustom=!!(c&&Array.isArray(c.questions)&&c.questions.length);
 const pendingKeys=keys.filter(k=>!state.responsesLocal[k]);
 const total=keys.length+(hasCustom?1:0);
 const remaining=pendingKeys.length+(hasCustom&&customPending()?1:0);
 const secs=pendingKeys.reduce((s,k)=>s+qItemCount(k)*12,0)+(hasCustom&&customPending()?c.questions.length*45:0);
 return {total,done:total-remaining,remaining,pendingKeys,hasCustom,minutes:Math.max(1,Math.round(secs/60))};
}
function encouragement(p){
 if(p.remaining<=0) return 'Você terminou tudo. Muito obrigado! 🎉';
 if(p.remaining===1) return 'Falta só mais um! Você está quase terminando. 💪';
 if(p.remaining===2) return 'Faltam só 2. Já está quase acabando!';
 if(p.done>0 && p.done>=p.total/2) return 'Você já passou da metade! Faltam '+p.remaining+'.';
 if(p.done>0) return 'Ótimo começo! Continue assim.';
 return 'Vamos começar? Vá no seu ritmo.';
}
function progressBarHtml(p){
 const pct=p.total?Math.round(p.done/p.total*100):0;
 return `<div class="tubo-topo"><span>${p.done} de ${p.total} concluído${p.total>1?'s':''}</span><span>${pct}%</span></div>${tubo(pct,'geral')}`;
}
function nextStep(){ const p=progressInfo(); if(p.pendingKeys.length) return {type:'q',key:p.pendingKeys[0]}; if(p.hasCustom&&customPending()) return {type:'custom'}; return null; }
function startStep(step){
 if(!step){ state.view='thanks'; return; }
 if(step.type==='custom'){ state.customDraft=null; state.customIdx=null; state.view='custom'; return; }
 state.qKey=step.key; state.qIndex=0; state.qAnswers=new Array(qItemCount(step.key)).fill(null); state.view='instructions';
}
function stepLabel(step){ return step ? (step.type==='custom' ? 'perguntas do seu fisioterapeuta' : aboutPhrase(step.key)) : ''; }
if(typeof window!=='undefined' && window.addEventListener){
 window.addEventListener('beforeunload',e=>{
  const midQ = state.view==='wizard' && Array.isArray(state.qAnswers) && state.qAnswers.some(v=>v!==null&&v!==undefined);
  const midC = state.view==='custom' && Array.isArray(state.customDraft) && Number.isInteger(state.customIdx) && (()=>{const c=state.responsesLocal[CUSTOM_KEY]; const d=(state.customDraft[state.customIdx]||'').trim(); return !!d && d!==((c&&c.answers&&c.answers[state.customIdx])||'');})();
  if(midQ||midC){ e.preventDefault(); e.returnValue=''; }
 });
}

if(new URLSearchParams(window.location.search).get('devtest')==='1')window.CLINIMETRIC_TEST_RESULT=runSelfTests();

const views = {

landing(){
 return topo('Gabriel dos Santos','Avaliação Funcional')+`
 <main>
  <h1>Antes de começar</h1>
  <p class="sub">Você vai responder alguns questionários curtos sobre como seu problema de saúde afeta seu dia a dia. Não existe resposta certa ou errada — responda com o que reflete melhor sua situação atual.</p>
  <div class="card vidro">
   <label class="field" for="pname">Seu nome completo</label>
   <input type="text" id="pname" placeholder="Nome completo" autocomplete="name">
   <p class="falta">Escreva seu nome para começar.</p>
   <label class="field" for="pphone">Telefone (opcional)</label>
   <input type="tel" id="pphone" placeholder="(00) 00000-0000" autocomplete="tel">
  </div>
  <button type="button" class="link-pro" id="toAdmin">Área do profissional</button>
 </main>`+barra('<button type="button" class="btn btn-primary" id="startBtn">Começar</button>');
},

list(){
 const p=progressInfo(), nx=nextStep(), c=state.responsesLocal&&state.responsesLocal[CUSTOM_KEY];
 const linha=(atributo,titulo,apoio,feito,rotulo)=>`<button type="button" class="qcard${feito?' feito':''}" ${atributo}>
    <span class="bola" aria-hidden="true">${ico(feito?'certo':'seta')}</span>
    <span class="qcard-txt"><span class="qcard-title">${titulo}</span><span class="qcard-sub">${apoio}</span></span>
    <span class="badge ${feito?'badge-done':'badge-pending'}">${rotulo}</span>
   </button>`;
 const rows=activeKeys(state.assignedKeys).map(k=>{
  const done=!!state.responsesLocal[k];
  return linha(`data-q="${k}"`,escapeHtml(aboutOf(k)),QUESTIONNAIRES[k].title,done,done?statusLabel(effectiveStatus(k,state.responsesLocal[k])):'pendente');
 }).join('');
 return topo('Olá, '+escapeHtml(state.patientName.split(' ')[0]),'Sua avaliação')+`
 <main>
  <section class="card vidro">
   ${progressBarHtml(p)}
   <p class="destaque">${encouragement(p)}</p>
   ${p.remaining>0?`<p class="sub">Faltam <strong>${p.remaining}</strong> de ${p.total}. Tempo estimado: cerca de <strong>${p.minutes} minuto${p.minutes>1?'s':''}</strong>. Cada questionário fica salvo assim que você termina ele, então, se precisar parar, termine o que estiver respondendo antes de sair.</p>
   <p class="aseguir">A seguir: <strong>${escapeHtml(stepLabel(nx))}</strong></p>`:`<p class="sub">Suas respostas já foram enviadas ao seu fisioterapeuta.</p>`}
  </section>
  <p class="sub entre">Você também pode escolher a ordem tocando em qualquer item abaixo.</p>
  ${(state.assignedKeys||[]).some(k=>!canAdministerInstrument(k))?`<p class="sub">Há instrumentos bloqueados nesta atribuição. ${BLOCKED_MESSAGE} Entre em contato com o profissional responsável.</p>`:''}
  ${rows}
  ${(c&&(c.questions||[]).length)?linha('id="customCard"','Perguntas do seu fisioterapeuta','Responda escrevendo ou falando',!customPending(),customPending()?'pendente':'respondido'):''}
  ${p.remaining>0?'<button type="button" class="btn btn-ghost largo" id="finishBtn">Parar por agora</button>':''}
 </main>`+barra(p.remaining>0
  ?`<button type="button" class="btn btn-primary" id="contBtn" aria-label="${p.done?'Continuar':'Começar'}: ${escapeHtml(stepLabel(nx))}">${p.done?'Continuar':'Começar'}${ico('seta')}</button>`
  :'<button type="button" class="btn btn-primary" id="finishBtn">Concluir</button>');
},

instructions(){
 const q=QUESTIONNAIRES[state.qKey], pi=progressInfo(), n=qItemCount(state.qKey);
 return topo(`Questionário ${ordemAtual(pi)} de ${pi.total}`,nomeCurto(q))+`
 <main>
  <section class="card vidro">
   ${progressBarHtml(pi)}
   <h1 class="destaque grande">Agora, ${escapeHtml(aboutPhrase(state.qKey))}.</h1>
   <p class="sub">São ${n} pergunta${n>1?'s':''} neste questionário.${pi.remaining<=1?' É o último! 💪':''}</p>
   <p class="qnome">${q.title}</p>
  </section>
  <section class="aviso ambar">
   <h2>${ico('alerta')}Responda com sinceridade</h2>
   <p>Marque exatamente como você está <strong>hoje</strong>. <strong>Não aumente e não diminua nada.</strong></p>
   <p>Suas respostas são comparadas com o exame, com os seus documentos médicos e com as suas outras respostas. Respostas exageradas ou que não correspondem à realidade <strong>enfraquecem o seu laudo</strong>, em vez de ajudar.</p>
   <p>Se não entender alguma pergunta, pergunte ao seu fisioterapeuta antes de responder.</p>
  </section>
  <section class="card">
   <p class="orienta">${escapeHtml(q.intro||'Observe o período indicado em cada pergunta.')}</p>
   <p class="sub">Não existe resposta certa ou errada. Responda com sinceridade, mesmo que a resposta pareça leve ou grave. Observe a janela de tempo de cada instrumento.</p>
   <p class="sub">Se tiver dúvida sobre o que uma pergunta quer dizer, pergunte antes de responder.</p>
   ${ITEM_HELP[state.qKey]?`<p class="ajuda">${ico('dica')}<span>A lâmpada mostra uma explicação do Gabriel. Ela só ajuda a entender e não faz parte do questionário.</span></p>`:''}
   ${state.qKey==='psfs'?'<p class="sub">Pense em atividades do seu dia a dia que ficaram difíceis por causa do seu problema de saúde. Pode ser qualquer coisa: uma tarefa em casa, no trabalho, um hobby, um movimento específico. Escolha as que realmente afetam sua rotina.</p>':''}
  </section>
  ${state.qKey==='psfs'?`<section class="aviso azul">
   <h2>${ico('lapis')}Como responder: em cada tela, escreva o NOME de UMA atividade (ex.: Varrer a casa) e dê uma nota. Não precisa explicar o motivo. São 3 telas.</h2>
   <h2>Atenção: neste questionário a nota funciona ao contrário dos outros</h2>
   <p><strong>Quanto MAIOR a nota, MELHOR você consegue fazer a atividade.</strong></p>
   <p>🔴 <strong>0</strong> = NÃO CONSIGO fazer de jeito nenhum</p>
   <p>🟡 <strong>5</strong> = consigo fazer pela metade, com bastante dificuldade</p>
   <p>🟢 <strong>10</strong> = CONSIGO fazer normalmente, como antes do problema</p>
  </section>`:''}
 </main>`+barra('<button type="button" class="btn btn-primary" id="startQBtn">Entendi, começar</button>');
},

wizard(){
 const q=QUESTIONNAIRES[state.qKey], i=state.qIndex, secoes=q.type==='sections', pi=progressInfo();
 const total=secoes?q.data.length:q.items.length, current=secoes?q.data[i]:q.items[i], val=state.qAnswers[i];
 const pct=Math.round(i/total*100);
 const itemHelp=(ITEM_HELP[state.qKey]&&ITEM_HELP[state.qKey][i])||null;
 const helpRotulo=!itemHelp||itemHelp[0]==='='?'':itemHelp[0]==='!'?'Para responder':'Em outras palavras';
 const helpHtml=itemHelp?`<p class="ajuda">${ico('dica')}<span>${helpRotulo?`<b>${helpRotulo}</b>`:''}${escapeHtml(itemHelp.replace(/^[!=]/,''))}</span></p>`:'';
 const naBtnHtml=q.answerPolicy.allowNA?`<button type="button" class="btn btn-ghost largo" id="naBtn" aria-pressed="${val==='NA'}">${val==='NA'?'✓ Marcado como "não se aplica" — toque numa opção acima para responder mesmo assim':'Deixar este item sem resposta'}</button>`:'';
 const pergunta=t=>`<h1 class="qtext${t.length>120?' comprida':''}">${t}</h1>`;
 const opcao=(v,t,sel,classe='',extra='')=>`<button type="button" class="opt${classe}${sel?' selected':''}" data-val="${v}" aria-pressed="${sel}"${extra}><span class="bola" aria-hidden="true">${ico('certo')}</span><span class="opt-txt">${t}</span></button>`;
 const numero=(n,sel,classe='',legenda='',rotulo='')=>`<button type="button" class="opt num${classe}${sel?' selected':''}" data-val="${n}" aria-pressed="${sel}"${rotulo?` aria-label="${escapeHtml(rotulo)}"`:''}>${n}${legenda}</button>`;
 const pontas=(a,b)=>`<div class="pontas"><p><b>0</b> = ${a}</p><p><b>10</b> = ${b}</p></div>`;
 const alternativas=opts=>{
  if(!escala0a10(opts)) return `<div class="opcoes">${opts.map((o,n)=>opcao(n,o,val===n)).join('')}</div>`;
  const ponta=o=>o.replace(/^\d+(\s*—\s*)?/,'');
  return (ponta(opts[0])?pontas(ponta(opts[0]),ponta(opts[10])):'')+`<div class="numeros">${opts.map((o,n)=>numero(n,val===n,'','',o)).join('')}</div>`;
 };
 let body='', dica='', erro='';
 if(q.special?.[i]==='diseases'){
  const v=val||{entries:Array(51).fill(null),details:{}};
  const niveis=['Não possuo','Minha opinião','Diagnóstico médico','Minha opinião e diagnóstico médico'];
  dica=`Respondidas: ${v.entries.filter(n=>n!==null).length} de ${WAI_DISEASES.length}`;
  body=pergunta(escapeHtml(current[0]))+helpHtml+'<p class="sub">Selecione uma resposta para cada condição. Não deixe condições não existentes sem resposta.</p>'
   +WAI_DISEASES.map((label,n)=>`<div class="condicao${v.entries[n]===null?'':' ok'}">
     <label for="disease-${n}">${n+1}. ${escapeHtml(label)}</label>
     <select class="disease-select" id="disease-${n}" data-index="${n}"><option value="">Selecione</option>${niveis.map((t,j)=>`<option value="${j}" ${v.entries[n]===j?'selected':''}>${t}</option>`).join('')}</select>
     ${WAI_DETAILS.includes(n)&&v.entries[n]>0?`<label>Especifique <input type="text" class="disease-detail" id="detalhe-${n}" data-index="${n}" maxlength="1000" value="${escapeHtml(v.details[n]||'')}"></label>`:''}
    </div>`).join('');
 } else if(q.special?.[i]==='multi'){
  const v=val||[];
  body=pergunta(escapeHtml(current[0]))+helpHtml+`<div class="opcoes">${current[1].map((o,n)=>opcao(n,escapeHtml(o),v.includes(n),' multi-opt')).join('')}</div>`;
 } else if(secoes){
  body=pergunta(current[0])+helpHtml+alternativas(current[1])+naBtnHtml;
 } else if(q.type==='likert'){
  body=pergunta(current)+helpHtml+alternativas(q.optsPerItem?q.optsPerItem[i]:q.opts)+naBtnHtml;
 } else if(q.type==='yesno'){
  body=pergunta(current)+helpHtml+`<div class="opcoes">${opcao(1,'Sim',val===1)}${opcao(0,'Não',val===0)}</div>`+naBtnHtml;
 } else if(q.type==='sliders'){
  body=pergunta(current)+helpHtml+pontas('sem dor nenhuma','a pior dor que você pode imaginar')+`<div class="numeros">${[0,1,2,3,4,5,6,7,8,9,10].map(n=>numero(n,val===n)).join('')}</div>`;
 } else if(q.type==='psfs'){
  const ex=val||{activity:'',score:null}, sc=ex.score, temNota=Number.isInteger(sc), at=(ex.activity||'').trim();
  const confirmar=temNota&&sc>=7&&((state.psfsConfirm||{})[i]!==sc);
  const antes=state.qAnswers.slice(0,i).filter(a=>a&&a.activity&&!a.skipped).map(a=>a.activity);
  const comprida=/porque|pois|por causa|tenho que|não consigo/i.test(ex.activity||'')||(ex.activity||'').length>40;
  erro='<div id="psfsErr" class="erro" role="alert" style="display:none"></div>';
  body=pergunta(current)+(ex.skipped?'<p class="sub">Você optou por não citar essa atividade. Pode seguir para a próxima tela.</p>':`
  <section class="aviso azul">
   <h2>${ico('lapis')}Escreva só o NOME de UMA atividade</h2>
   <p>Uma atividade do seu dia a dia que ficou difícil por causa do seu problema. <strong>Não precisa explicar o motivo.</strong></p>
   <p>Exemplos: <strong>Varrer a casa</strong> · <strong>Lavar o banheiro</strong> · <strong>Subir escada</strong> · <strong>Carregar sacola</strong></p>
   <p>Se você tem mais de uma, coloque uma em cada tela. São 3 telas.</p>
  </section>
  ${antes.length?`<p class="sub">Você já colocou: ${antes.map(x=>'<strong>'+escapeHtml(x)+'</strong>').join(' · ')}. Agora escreva <strong>outra</strong>.</p>`:''}
  <label class="passo" for="psfsActivity">1º · Escreva a atividade aqui:</label>
  <input type="text" id="psfsActivity" class="forte" maxlength="60" placeholder="Ex.: Varrer a casa" value="${escapeHtml(ex.activity||'')}">
  <div id="psfsLongHint" class="aviso ambar curto" style="display:${comprida?'block':'none'}">Basta o <strong>nome</strong> da atividade, sem explicar. Ex.: <strong>Lavar o banheiro</strong>. A dificuldade você mostra na nota abaixo.</div>
  <h2 class="passo">2º · Hoje, quanto você CONSEGUE fazer essa atividade?</h2>
  <section class="aviso contrario">
   <h2>${ico('alerta')}ESTE É DIFERENTE DOS OUTROS!</h2>
   <p><strong>QUANTO MAIOR A NOTA, MENOR A DIFICULDADE.</strong></p>
   <p>🔴 <strong>0</strong> = NÃO CONSIGO fazer de jeito nenhum</p>
   <p>🟢 <strong>10</strong> = CONSIGO fazer normalmente, como antes</p>
  </section>
  ${state.psfsLowHint===i&&!temNota?'<div class="aviso vermelho curto mostrar"><strong>👇 Sem problema! Então toque em um número BAIXO (os vermelhos, perto do 0).</strong></div>':''}
  <div class="numeros psfs">${[0,1,2,3,4,5,6,7,8,9,10].map(n=>numero(n,sc===n,' psfs-num '+(n<=3?'baixo':n<=6?'medio':'alto'),n===0?'<small>não<br>consigo</small>':n===10?'<small>consigo<br>normal</small>':'')).join('')}</div>
  ${confirmar?`<section class="aviso contrario mostrar">
   <h2>Confirme, por favor</h2>
   <p>Você marcou <strong>${sc}</strong>. Neste questionário isso quer dizer que você ${sc===10?'consegue fazer':'consegue fazer quase normalmente'} ${at?'<strong>'+escapeHtml(at)+'</strong>':'essa atividade'}, ${sc===10?'<strong>sem nenhuma dificuldade</strong>, como antes do problema':'com <strong>pouca dificuldade</strong>'}.</p>
   <p><strong>Você tem certeza?</strong></p>
   <button type="button" class="btn btn-primary largo" id="psfsYes">Sim, tenho certeza: tenho pouca ou nenhuma dificuldade</button>
   <button type="button" class="btn btn-ghost largo perigo" id="psfsNo">Não, me confundi: tenho MUITA dificuldade</button>
  </section>`:''}
  ${temNota&&!confirmar?`<div class="aviso azul curto">Você marcou <strong>${sc}</strong>: quer dizer que ${sc===0?'você <strong>não consegue</strong> fazer essa atividade de jeito nenhum':sc<=3?'você consegue fazer essa atividade <strong>muito pouco</strong>':sc<=6?'você consegue fazer essa atividade <strong>pela metade</strong>, com bastante dificuldade':sc<=9?'você consegue fazer essa atividade <strong>quase normalmente</strong>, com pouca dificuldade':'você consegue fazer essa atividade <strong>normalmente</strong>, como antes do problema'}. Se não for isso, toque em outro número.</div>`:''}
  ${temNota&&!at?'<div class="aviso vermelho curto"><strong>☝️ Falta escrever o nome da atividade no campo lá de cima (passo 1º).</strong></div>':''}`);
 } else if(q.type==='nmq'){
  const ex=val||{y12:null,impede:null,care:null,y7:null};
  body=pergunta(current)+helpHtml+Object.entries(NMQ_FIELDS).map(([campo,rotulo])=>`<div class="par" role="group" aria-label="${escapeHtml(rotulo)}">
    <p>${rotulo}</p>
    <div class="par-botoes">${[[1,'Sim'],[0,'Não']].map(([v,t])=>opcao(v,t,ex[campo]===v,' nmq-opt',` data-field="${campo}"`)).join('')}</div>
   </div>`).join('');
 }
 const nextDisabled=q.type==='psfs'?false:!(itemComplete(q,i,val)||(val==='NA'&&q.answerPolicy.allowNA));
 const verIntro=!!(state.introVer&&state.introVer.k===state.qKey&&state.introVer.aberta), base=fraseBase(q);
 return topo(`Pergunta ${i+1} de ${total}`,`Questionário ${ordemAtual(pi)} de ${pi.total}`,{pct})+`
 <main>
  ${q.intro?`<details class="intro" id="introQ" ${verIntro?'open':''}><summary><span class="qnome">${nomeCurto(q)}</span><span class="intro-ver">${ico('info')}Como responder</span></summary><p>${q.intro}</p></details>`:''}
  ${base?`<p class="base">${base}</p>`:''}${body}
 </main>`+barra(`<button type="button" class="btn btn-ghost" id="backBtn">${i===0?'Cancelar':'Voltar'}</button><button type="button" class="btn btn-primary" id="nextBtn" ${nextDisabled?'disabled':''}>${i===total-1?'Concluir':'Próxima'}</button>`,{dica,erro});
},

justDone(){
 const next=activeKeys(state.assignedKeys).filter(k=>!state.responsesLocal[k])[0], p=progressInfo();
 return topo('Gabriel dos Santos','Avaliação Funcional')+`
 <main class="center-msg">
  <span class="selo" aria-hidden="true">${ico('certo')}</span>
  <h1>Respondido com sucesso</h1>
  ${next?`<section class="card vidro">${progressBarHtml(p)}<p class="destaque">${encouragement(p)}</p><p class="aseguir">A seguir: <strong>${escapeHtml(aboutPhrase(next))}</strong></p></section>
  <button type="button" class="btn btn-ghost largo" id="seeListBtn">Ver lista completa</button>`
  :`<p class="sub">${customPending()?'Você concluiu os questionários. Agora, algumas perguntas do seu fisioterapeuta.':'Você concluiu todos os questionários. Obrigado! Só um instante...'}</p>`}
 </main>`+(next?barra('<button type="button" class="btn btn-primary conta" id="nextQBtn">Continuar agora</button>'):'');
},

ifbr(){
 const p=state.patients.find(x=>x.id===state.ifbrPatientId); if(!p){ return topo('IFBr-A','Preenchido pelo profissional')+'<main><p class="sub">Paciente não encontrado.</p></main>'; }
 const f=state.ifbrDraft;
 const opt=v=>['',25,50,75,100].map(n=>`<option value="${n}" ${v===n||(n===''&&v==null)?'selected':''}>${n===''?'—':n}</option>`).join('');
 let rows='', curD=0;
 IFBR_ACTS.forEach((a,i)=>{
  if(a.d!==curD){ curD=a.d; rows+=`<h2 class="dominio">${a.d}. Domínio ${escapeHtml(IFBR_DOMAINS[a.d-1].name)}</h2>`; }
  rows+=`<div class="ativ">
   <div class="sname">${a.code} ${escapeHtml(a.name)}</div>
   <div class="ativ-notas">
    <label>Sua pontuação <select data-ifbr="own" data-i="${i}">${opt(f.own[i])}</select></label>
    <label>INSS · Serviço Social <select data-ifbr="ss" data-i="${i}">${opt(f.ss[i])}</select></label>
    <label>INSS · Médico perito <select data-ifbr="mp" data-i="${i}">${opt(f.mp[i])}</select></label>
   </div>
   <div class="barreiras"><p>Barreiras (assinalar quando a pontuação for 25 por causa de barreira externa):</p>${IFBR_BARRIERS.map(([c,l])=>`<label><input type="checkbox" data-bar="${i}" value="${c}" ${(f.barriers[i]||[]).includes(c)?'checked':''}> ${l}</label>`).join('')}</div>
  </div>`;
 });
 const chk=(group,key,label)=>`<label class="marca"><input type="checkbox" data-${group}="${key}" ${f[group==='tipo'?'types':group==='emb'?'emb':'semAuxilio'][key]?'checked':''}> <span>${escapeHtml(label)}</span></label>`;
 return topo('IFBr-A — '+escapeHtml(p.name),'Preenchido pelo profissional',{acao:'<button type="button" class="mode-toggle" id="ifbrBack">Voltar</button>'})+`
 <main>
  <section class="card vidro">
   <p class="sub">Índice de Funcionalidade Brasileiro aplicado à aposentadoria da pessoa com deficiência (Portaria Interministerial AGU/MPS/MF/SEDH/MP nº 1/2014). A pontuação deve refletir o <strong>desempenho</strong> (o que a pessoa faz no seu ambiente habitual), não a capacidade. Se varia com o ambiente ou a hora do dia, pontue o nível de maior dependência.</p>
   <details><summary>Escala de pontuação oficial (Quadro 1)</summary>${IFBR_SCALE.map(([n,t])=>`<p><strong>${n}</strong>: ${escapeHtml(t)}</p>`).join('')}</details>
  </section>
  <section class="card">
   <label class="field" for="ifbrDate">Data da avaliação</label><input type="text" id="ifbrDate" value="${escapeHtml(f.date||'')}" placeholder="AAAA-MM-DD">
   <label class="field" for="ifbrInformant">Quem prestou as informações</label><input type="text" id="ifbrInformant" value="${escapeHtml(f.informant||'')}" placeholder="A própria pessoa, familiar, ambos...">
   <p class="field">Tipo de deficiência</p>${IFBR_TYPES.map(([k,l])=>chk('tipo',k,l)).join('')}
   <p class="field">Modelo linguístico Fuzzy — questões emblemáticas (Formulário 4)</p>${IFBR_GROUPS.map(g=>chk('emb',g.key,g.label+': '+g.emb)).join('')}
   <p class="field">Não dispõe do auxílio de terceiros sempre que necessário</p>${IFBR_GROUPS.map(g=>chk('aux',g.key,g.label)).join('')}
   <p class="sub">O sistema aplica o Fuzzy quando há o tipo de deficiência marcado, a condição de pontuação do Formulário 4 e a questão emblemática positiva (item 4.c da Portaria). O item "não dispõe do auxílio de terceiros" é registrado no relatório, mas não altera a conta automaticamente, porque sua aplicação tem leituras divergentes.</p>
  </section>
  <section class="card"><div id="ifbrResult" aria-live="polite"></div></section>
  <section class="card">${rows}
   <label class="field" for="ifbrNotes">Observações / história clínica e social</label>
   <textarea id="ifbrNotes" rows="5">${escapeHtml(f.notes||'')}</textarea>
  </section>
 </main>`+barra('<button type="button" class="btn btn-primary" id="ifbrSave">Salvar avaliação IFBr-A</button>',{erro:'<div id="ifbrErr" class="erro" role="alert" style="display:none"></div>'});
},

custom(){
 const c=state.responsesLocal[CUSTOM_KEY]||{questions:[],answers:[]};
 const N=c.questions.length, saved=c.answers||[];
 if(!Array.isArray(state.customDraft)) state.customDraft=c.questions.map((q,i)=>saved[i]||'');
 if(!Number.isInteger(state.customIdx)){ const f=c.questions.findIndex((q,i)=>!saved[i]); state.customIdx=f<0?0:f; }
 const i=state.customIdx, done=c.questions.filter((q,k)=>saved[k]).length, pct=Math.round(done/N*100), grava=activeRec&&activeRecIdx===i;
 const isSaved=!!saved[i] && saved[i]===(state.customDraft[i]||'').trim();
 return topo(`Pergunta ${i+1} de ${N}`,'Perguntas do seu fisioterapeuta',{pct})+`
 <main>
  ${i===0?`<section class="aviso ambar curto"><p>${ico('alerta')}<strong>Responda com sinceridade</strong>, exatamente como você está hoje. Não aumente e não diminua nada. Cada resposta é <strong>enviada na hora</strong> em que você toca em "Enviar resposta", então você pode parar e continuar depois pelo mesmo link.</p></section>`:''}
  <h1 class="qtext">${escapeHtml(c.questions[i])}</h1>
  <section class="card vidro">
   ${SpeechRec?`<button type="button" class="btn fala" id="micBtn" style="background:${grava?'#C00000':'#1D6F42'}">${grava?'⏹ Toque aqui para PARAR de gravar':'🎤 Toque aqui para RESPONDER FALANDO'}</button>
   <p class="sub">Fale normalmente. O que você falar aparece escrito no quadro abaixo para você conferir.</p>`:''}
   <label class="field" for="cqOne">${SpeechRec?'Ou escreva aqui:':'Escreva aqui a sua resposta:'}</label>
   <textarea id="cqOne" class="forte" rows="5" placeholder="Sua resposta...">${escapeHtml(state.customDraft[i]||'')}</textarea>
   ${isSaved?`<p class="enviada">${ico('certo')}Resposta já enviada. Se quiser, pode alterar e enviar de novo.</p>`:''}
  </section>
  <p class="sub entre">${done} de ${N} respondida${N>1?'s':''}</p>
  <button type="button" class="btn btn-ghost largo" id="customPrevBtn">${i===0?'Voltar à lista':'← Pergunta anterior'}</button>
 </main>`+barra(`<button type="button" class="btn btn-primary" id="sendOneBtn">${i===N-1?'✓ Enviar resposta e terminar':'✓ Enviar resposta e ir para a próxima'}</button>`,{erro:'<div id="customErr" class="erro" role="alert" style="display:none"></div>'});
},

paused(){
 const p=progressInfo();
 return topo('Gabriel dos Santos','Avaliação Funcional')+`
 <main class="center-msg">
  <span class="selo" aria-hidden="true">${ico('certo')}</span>
  <h1>Tudo bem, suas respostas estão salvas</h1>
  <section class="card vidro">${progressBarHtml(p)}
   <p class="destaque">Faltam ${p.remaining} de ${p.total} (cerca de ${p.minutes} minuto${p.minutes>1?'s':''}).</p>
   <p class="sub">Seu fisioterapeuta precisa de todas as respostas para fazer o laudo. Quando puder, abra <strong>o mesmo link</strong> que você recebeu e continue de onde parou.</p>
  </section>
 </main>`+barra('<button type="button" class="btn btn-primary" id="resumeBtn">Na verdade, quero continuar agora</button>');
},

thanks(){
 return topo('Gabriel dos Santos','Avaliação Funcional')+`
 <main class="center-msg fim">
  <span class="selo" aria-hidden="true">${ico('certo')}</span>
  <h1>Obrigado, ${escapeHtml(state.patientName.split(' ')[0])}.</h1>
  <p class="sub">Recebi suas respostas e vou ver todas.</p>
 </main>`;
},

invalidLink(){
 return topo('Gabriel dos Santos','Avaliação Funcional')+`
 <main class="center-msg">
  <span class="selo neutro" aria-hidden="true">${ico('link')}</span>
  <h1>Link não encontrado</h1>
  <p class="sub">Esse endereço não foi encontrado. Confirme se copiou o link completo, ou entre em contato com seu fisioterapeuta para receber um novo.</p>
 </main>`;
},

adminGate(){
 return topo('Área do profissional','Digite seu PIN',{acao:'<button type="button" class="mode-toggle" id="toPatient">Voltar</button>'})+`
 <main>
  <div class="card vidro">
   <label class="field" for="pin">PIN de acesso</label>
   <input type="text" class="pin" id="pin" inputmode="numeric" pattern="[0-9]*" maxlength="6" placeholder="••••••" autocomplete="off" autofocus>
   ${state.authError?`<div class="erro" role="alert">${state.authError}</div>`:''}
   <button type="button" class="btn btn-primary largo" id="loginBtn">Entrar</button>
   <p class="sub">Depois da primeira vez, este navegador lembra de você — não vai pedir de novo.</p>
  </div>
 </main>`;
},

dashboard(){
 const q=(state._search||'').toLowerCase();
 const filtered=state.patients.filter(p=>p.name.toLowerCase().includes(q));
 const rows=filtered.map(p=>{
  const open=state.openPatient===p.id, keys=Object.keys(p.responses||{}).filter(k=>k!==CUSTOM_KEY);
  const inner=keys.map(k=>{
   const r=p.responses[k], detailKey=p.id+'::'+k, isOpen=!!state.openDetails[detailKey];
   return `<div class="score-line">
    <div class="score-topo"><div class="sname">${(QUESTIONNAIRES[k]||{title:k}).title}</div><span class="pill">${statusLabel(effectiveStatus(k,r))}</span></div>
    <div class="sdetail${k==='eva'||k==='psfs'?' forte':''}">${scoreLines(k,r).map(escapeHtml).join('<br>')}</div>
    <button type="button" class="del-link ver" id="ver-${detailKey}" data-toggledetail="${detailKey}" aria-expanded="${isOpen}">${isOpen?'ocultar':'ver respostas'}</button>
    ${isOpen?renderItemDetail(k,r):''}
   </div>`;
  }).join('')||'<p class="sub">Nenhum questionário respondido ainda.</p>';
  const actionsHtml=(keys.length||customOf(p)||p.ifbr)?`<div class="dupla">
    <button type="button" class="btn btn-ghost" data-copyreport="${p.id}">Copiar tudo</button>
    <button type="button" class="btn btn-ghost" data-downloadreport="${p.id}">Baixar .txt</button>
   </div>`:'';
  return `<article class="patient-row${open?' aberto':''}">
   <div class="patient-head" data-toggle="${p.id}">
    <div><button type="button" class="patient-name" id="abre-${p.id}" aria-expanded="${open}">${escapeHtml(p.name)}</button><div class="patient-meta">${new Date(p.created_at).toLocaleString('pt-BR')} · ${keys.length}/${(p.assigned&&p.assigned.length)?p.assigned.length:QORDER.length} questionários</div></div>
    <button type="button" class="del-link" data-del="${p.id}">excluir</button>
   </div>
   <div class="patient-body ${open?'open':''}">${open?actionsHtml+inner+haqReminderHtml(p)+helpNoteHtml(p)+flagsHtml(p)+customHtml(p)+ifbrCardHtml(p):''}</div>
  </article>`;
 }).join('');
 const now=new Date(), upcomingSlots=(state.slots||[]).filter(s=>new Date(s.slot_time)>=now);
 const slotsHtml=upcomingSlots.length?`<div class="rola" data-rola="horarios">${upcomingSlots.map(s=>`<div class="horario${s.booked_by_name?' ocupado':''}">
    <div><strong>${new Date(s.slot_time).toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'short'})}</strong><span>${s.booked_by_name?`Agendado — ${escapeHtml(s.booked_by_name)} · ${escapeHtml(s.booked_by_phone||'sem telefone')}`:'Disponível'}</span></div>
    <button type="button" class="del-link" data-delslot="${s.id}">excluir</button>
   </div>`).join('')}</div>`:'<p class="sub">Nenhum horário cadastrado ainda.</p>';
 return topo('Painel do profissional',`${state.patients.length} pacientes registrados`,{acao:'<button type="button" class="mode-toggle" id="logoutBtn">Sair</button>'})+`
 <main class="painel">
  <div class="painel-lado">
   <section class="card">
    <h2>Agenda de teleconsultas (até 10 min)</h2>
    <p class="sub">Suas janelas fixas de atendimento: 8h30–12h e 19h–22h. Escolha uma data e gere os horários de 10 em 10 minutos automaticamente.</p>
    <div class="campos"><input type="date" id="bulkDate" aria-label="Data"><p class="falta">Escolha a data.</p><button type="button" class="btn btn-primary" id="genDayBtn">Gerar esse dia</button></div>
    <div class="campos varios"><span>ou gere vários dias de uma vez:</span><input type="number" id="bulkDays" min="1" max="30" value="7" aria-label="Quantos dias"><span>dias</span><button type="button" class="btn btn-ghost" id="genRangeBtn">Gerar</button></div>
    <details id="horarioAvulso"><summary>Adicionar um horário específico (fora do padrão)</summary>
     <div class="campos"><input type="datetime-local" id="newSlotTime" aria-label="Data e hora"><button type="button" class="btn btn-ghost" id="addSlotBtn">+ Adicionar</button></div>
    </details>
    ${slotsHtml}
   </section>
   <section class="card">
    <h2>Gerar link para um paciente específico</h2>
    <input type="text" id="newName" placeholder="Nome completo do paciente" aria-label="Nome completo do paciente">
    <p class="falta">Escreva o nome do paciente.</p>
    <input type="tel" id="newPhone" placeholder="Telefone (opcional)" aria-label="Telefone (opcional)">
    <p class="field">Questionários deste caso</p>
    <div class="busca">${ico('lupa')}<input type="text" id="qSearch" placeholder="Buscar questionário (ex.: joelho, sono, trabalho)..." aria-label="Buscar questionário"></div>
    <div class="dupla"><button type="button" class="btn btn-ghost" id="markAllBtn">Marcar todos</button><button type="button" class="btn btn-ghost" id="unmarkAllBtn">Desmarcar todos</button></div>
    <div class="rola" data-rola="questionarios">
     ${activeKeys().map(k=>`<label class="qcheck-row" data-search="${(QUESTIONNAIRES[k].title+' '+(QUESTIONNAIRES[k].about||'')).toLowerCase()}">
      <input type="checkbox" class="qcheck" value="${k}" ${canAdministerInstrument(k)?'checked':'disabled'}>
      <span><strong>${QUESTIONNAIRES[k].title}</strong><small>${canAdministerInstrument(k)?(QUESTIONNAIRES[k].about||''):administrationLabel(k)}</small></span>
     </label>`).join('')}
     <p class="sub" id="qSearchEmpty" style="display:none">Nenhum questionário encontrado com esse termo.</p>
    </div>
    <details id="condicoesUso"><summary>Condições de uso dos demais instrumentos</summary>${QORDER.filter(k=>!canAdministerInstrument(k)&&!ASSIGNMENT_ALIASES[k]).map(k=>`<p><strong>${escapeHtml(LEGACY_INSTRUMENTS[k]?.title||k)}</strong>: ${escapeHtml(metaOf(k).note)} <a href="${escapeHtml(metaOf(k).source)}" target="_blank" rel="noopener noreferrer">Fonte</a></p>`).join('')}</details>
    <label class="field" for="customQs">Perguntas específicas deste paciente (opcional)</label>
    <textarea id="customQs" rows="5" placeholder="Escreva uma pergunta por linha. Ex.:&#10;Me explica um dia normal no seu trabalho.&#10;Fez fisioterapia? Quanto tempo, e ajudou?"></textarea>
    <button type="button" class="btn btn-primary largo" id="genLinkBtn">Gerar link</button>
    <div id="linkResult" class="aviso azul curto" style="display:none">
     <div id="linkText"></div>
     <button type="button" class="btn btn-ghost largo" id="copyLinkBtn">Copiar link</button>
    </div>
   </section>
  </div>
  <div class="painel-pacientes">
   <div class="campos"><div class="busca">${ico('lupa')}<input type="text" class="searchbar" id="search" placeholder="Buscar por nome..." aria-label="Buscar paciente por nome" value="${escapeHtml(state._search||'')}"></div><button type="button" class="btn btn-ghost" id="refreshBtn">${ico('girar')}Atualizar</button></div>
   ${filtered.length?rows:'<div class="empty">Nenhum paciente encontrado.<br>Envie o link desta página para o paciente responder.</div>'}
  </div>
 </main>`;
}
};

function nomeCurto(q){ return q.title.split(' — ')[0]; }
/* Quando a pergunta só completa uma frase da orientação ("POR CAUSA DA MINHA COLUNA:"), a frase original aparece junto, em todas as perguntas. */
function fraseBase(q){ const t=(q.intro||'').trim(); return (/^[^.!?]*\?$/.test(t)?t:(t.match(/[^.!?]+:$/)||[''])[0]).trim(); }
/* Quem reabre um questionário já respondido vê a posição dele na lista, e não "7 de 6". */
function ordemAtual(p){ return state.responsesLocal[state.qKey]?activeKeys(state.assignedKeys).indexOf(state.qKey)+1:p.done+1; }
/* Notas de 0 a 10: viram botões de número, com o texto das duas pontas por extenso. Mesmas opções, mesma ordem. */
function escala0a10(opts){ return opts.length===11 && opts.every((o,n)=>(n===0||n===10)?new RegExp('^'+n+'(\\s*—|$)').test(o):o===String(n)); }

/* ---------- Bindings & fluxo ---------- */
function bind(){
 const $ = (id)=>document.getElementById(id);
 if(justDoneTimer){ clearTimeout(justDoneTimer); justDoneTimer=null; }

 if(state.view==='thanks'){
  if(!state.scheduleStep){
   $('schedYesBtn') && ($('schedYesBtn').onclick = async ()=>{
    state.scheduleSlots = await dbGetAvailableSlots();
    state.scheduleStep = 'slots';
    render();
   });
   $('schedNoBtn') && ($('schedNoBtn').onclick = ()=>{ state.scheduleStep='no'; render(); });
  } else if(state.scheduleStep==='slots'){
   document.querySelectorAll('[data-slot]').forEach(el=>{
    el.onclick = ()=>{ state.selectedSlotId = el.dataset.slot; state.scheduleStep='phone'; render(); };
   });
  } else if(state.scheduleStep==='phone'){
   $('confirmScheduleBtn').onclick = async ()=>{
    const phone = $('schedPhone').value.trim();
    if(!phone){ $('schedPhone').style.borderColor='#C00000'; return; }
    $('confirmScheduleBtn').disabled = true; $('confirmScheduleBtn').textContent='Agendando...';
    const affected = await dbBookSlot(state.selectedSlotId, state.patientName, phone);
    if(!affected){
     alert('Esse horário acabou de ser escolhido por outra pessoa. Escolha outro, por favor.');
     state.scheduleSlots = await dbGetAvailableSlots();
     state.scheduleStep = 'slots';
     render();
     return;
    }
    state.scheduleStep = 'done';
    render();
   };
  }
 }

 if(state.view==='landing'){
  $('toAdmin').onclick = ()=>{ state.view='adminGate'; render(); };
  $('startBtn').onclick = async ()=>{
   const name = $('pname').value.trim();
   if(!name){ $('pname').style.borderColor='#C00000'; return; }
   state.patientName = name;
   state.responsesLocal = {};
   $('startBtn').disabled = true; $('startBtn').textContent='Enviando...';
   state.patientId = await dbCreatePatient(name, $('pphone').value.trim());
   state.view='list'; render();
  };
 }

 if(state.view==='list'){
  document.querySelectorAll('.qcard[data-q]').forEach(el=>{
   el.onclick = ()=>{
    const k = el.dataset.q;
    if(!canAdministerInstrument(k)){ alert(BLOCKED_MESSAGE); return; }
    state.qKey=k; state.qIndex=0;
    const q = QUESTIONNAIRES[k];
    const len = q.type==='sections'? q.data.length : q.items.length;
    const existing = state.responsesLocal[k];
    if(existing && effectiveStatus(k,existing)==='LEGACY_INVALID'){ alert('Aplicação histórica incompatível com a versão atual — respostas preservadas apenas descritivamente. Solicite uma nova atribuição ao profissional.'); return; }
    state.qAnswers = existing && Array.isArray(existing.rawAnswers) ? cloneAnswers(existing.rawAnswers) : new Array(len).fill(null);
    state.view='instructions'; render();
   };
  });
  $('customCard') && ($('customCard').onclick = ()=>{ state.customDraft=null; state.customIdx=null; state.view='custom'; render(); });
  $('contBtn') && ($('contBtn').onclick = ()=>{ startStep(nextStep()); render(); window.scrollTo&&window.scrollTo(0,0); });
  $('finishBtn').onclick = ()=>{
   const p=progressInfo();
   if(p.remaining>0){
    if(!confirm('Ainda falta'+(p.remaining>1?'m ':' ')+p.remaining+' de '+p.total+' (cerca de '+p.minutes+' minuto'+(p.minutes>1?'s':'')+').\n\nSeu fisioterapeuta precisa de todas as respostas para fazer o laudo.\n\nQuer mesmo parar agora? Você pode voltar depois pelo mesmo link.')) return;
    state.view='paused'; render(); return;
   }
   state.view='thanks'; render();
  };
 }

 if(state.view==='instructions'){
  $('startQBtn').onclick = ()=>{ if(!canAdministerInstrument(state.qKey)){ alert(BLOCKED_MESSAGE); return; } state.qStartedAt=Date.now(); if(state.qKey==='psfs'){ state.psfsConfirm={}; state.psfsLowHint=null; } state.view='wizard'; render(); };
 }

 if(state.view==='wizard'){
  const q = QUESTIONNAIRES[state.qKey];
  const total = q.type==='sections'? q.data.length : q.items.length;
  if(q.special?.[state.qIndex]==='diseases'){
   if(!state.qAnswers[state.qIndex])state.qAnswers[state.qIndex]={entries:Array(51).fill(null),details:{}};
   document.querySelectorAll('.disease-select').forEach(el=>el.onchange=()=>{
    const a=state.qAnswers[state.qIndex],i=Number(el.dataset.index);
    a.entries[i]=el.value===''?null:Number(el.value);
    if(!a.entries[i])delete a.details[i];
    render();
   });
   document.querySelectorAll('.disease-detail').forEach(el=>el.oninput=()=>{
    state.qAnswers[state.qIndex].details[el.dataset.index]=el.value;
    $('nextBtn').disabled=!itemComplete(q,state.qIndex,state.qAnswers[state.qIndex]);
   });
  } else if(q.special?.[state.qIndex]==='multi'){
   if(!state.qAnswers[state.qIndex])state.qAnswers[state.qIndex]=[];
   document.querySelectorAll('.multi-opt').forEach(el=>el.onclick=()=>{
    const a=state.qAnswers[state.qIndex],n=Number(el.dataset.val);
    state.qAnswers[state.qIndex]=a.includes(n)?a.filter(v=>v!==n):[...a,n].sort((a,b)=>a-b);render();
   });
  }
 else if(q.type==='psfs'){
   if(!state.qAnswers[state.qIndex]) state.qAnswers[state.qIndex] = {activity:'', score:null, skipped:false};
   const activityInput = $('psfsActivity');
   if(activityInput){
    activityInput.oninput = ()=>{
     state.qAnswers[state.qIndex].activity = activityInput.value;
     const v=activityInput.value; const h=$('psfsLongHint'); if(h) h.style.display=(/porque|pois|por causa|tenho que|não consigo/i.test(v)||v.length>40)?'block':'none';
     const e=$('psfsErr'); if(e&&v.trim()) e.style.display='none';
    };
   }
   document.querySelectorAll('.psfs-num').forEach(el=>{
    el.onclick = ()=>{ state.qAnswers[state.qIndex].score = parseInt(el.dataset.val); state.psfsLowHint=null; render(); };
   });
   $('psfsYes') && ($('psfsYes').onclick = ()=>{ state.psfsConfirm=state.psfsConfirm||{}; state.psfsConfirm[state.qIndex]=state.qAnswers[state.qIndex].score; render(); });
   $('psfsNo') && ($('psfsNo').onclick = ()=>{ state.qAnswers[state.qIndex].score=null; state.psfsLowHint=state.qIndex; render(); });
   $('psfsSkipBtn') && ($('psfsSkipBtn').onclick = ()=>{
    state.qAnswers[state.qIndex].skipped = !state.qAnswers[state.qIndex].skipped;
    render();
   });
  } else if(q.type==='nmq'){
   if(!state.qAnswers[state.qIndex]) state.qAnswers[state.qIndex] = {y12:null, impede:null, care:null, y7:null};
   document.querySelectorAll('.nmq-opt').forEach(el=>{
    el.onclick = ()=>{
     const field = el.dataset.field;
     state.qAnswers[state.qIndex][field] = parseInt(el.dataset.val);
     render();
    };
   });
  } else {
   document.querySelectorAll('.opt').forEach(el=>{ el.onclick = ()=>{ state.qAnswers[state.qIndex] = parseInt(el.dataset.val); render(); }; });
   $('naBtn') && ($('naBtn').onclick = ()=>{
    state.qAnswers[state.qIndex] = (state.qAnswers[state.qIndex]==='NA') ? null : 'NA';
    render();
   });
  }
  $('backBtn').onclick = ()=>{ if(state.qIndex===0){ state.view='list'; render(); } else { state.qIndex--; render(); } };
  $('nextBtn').onclick = async ()=>{
   if(q.type==='psfs'){
    const cur=state.qAnswers[state.qIndex]||{}; const act=(cur.activity||'').trim(); const err=$('psfsErr');
    const show=msg=>{ if(err){ err.style.display='block'; err.textContent=msg; } const inp=$('psfsActivity'); if(inp&&!act&&inp.focus) inp.focus(); };
    if(!act){ show('☝️ Falta escrever o nome da atividade no passo 1º (lá em cima). Ex.: Varrer a casa.'); return; }
    if(!Number.isInteger(cur.score)){ show('👇 Falta tocar em um número de 0 a 10 no passo 2º.'); return; }
    if(cur.score>=7&&((state.psfsConfirm||{})[state.qIndex]!==cur.score)){ show('☝️ Confirme a sua nota no quadro amarelo acima antes de continuar.'); return; }
    const dup=state.qAnswers.slice(0,state.qIndex).some(a=>a&&a.activity&&a.activity.trim().toLowerCase()===act.toLowerCase());
    if(dup){ show('Você já colocou essa atividade. Escreva uma atividade diferente.'); return; }
   }
   if(state.qIndex < total-1){ state.qIndex++; render(); return; }
   const result = validateAndScore(state.qKey, state.qAnswers);
   if(state.qStartedAt){ result.timing={startedAt:new Date(state.qStartedAt).toISOString(),seconds:Math.round((Date.now()-state.qStartedAt)/1000)}; }
   result.help=helpShown(state.qKey);
   if(!canAdministerInstrument(state.qKey)){ alert(BLOCKED_MESSAGE); return; }
   if(result.status!=='VALID_OFFICIAL'){ alert(STATUS_MESSAGES[result.status]+' '+answerErrors(state.qKey,state.qAnswers).join('; ')); return; }
   $('nextBtn').disabled = true; $('nextBtn').textContent='Salvando...';
   try { await dbSaveResponses(state.patientId, {[state.qKey]:result}); }
   catch(error){ console.error(error); $('nextBtn').disabled=false; $('nextBtn').textContent='Concluir'; return; }
   state.responsesLocal[state.qKey] = result;
   state.view='justDone'; render();
  };
 }

 if(state.view==='ifbr'){
  const f=state.ifbrDraft;
  const showRes=()=>{ const s=ifbrSummary(f); const el=$('ifbrResult'); if(!el) return;
   el.innerHTML = (s.own.complete
     ? `<div class="sname">Sua pontuação: ${s.own.total} de 4.100${s.own.applied.length?' (Fuzzy aplicado: '+escapeHtml(s.own.applied.join(', '))+')':''}</div><div class="sdetail">Projeção na escala oficial (× 2): <strong>${s.projection}</strong> — ${escapeHtml(s.projectionClass)}. A classificação oficial soma dois avaliadores; isto é uma projeção.</div>`
     : `<div class="sname">Sua pontuação: ${s.own.filled}/41 atividades pontuadas</div>`)
    + (s.inss!=null?`<div class="sdetail" style="margin-top:6px;">INSS registrado: <strong>${s.inss}</strong> — ${escapeHtml(s.inssClass)} · <strong>${s.divergences.length}</strong> divergência(s) com a sua avaliação</div>`:(s.divergences.length?`<div class="sdetail" style="margin-top:6px;">${s.divergences.length} divergência(s) com as notas do INSS registradas</div>`:''));
  };
  showRes();
  document.querySelectorAll('[data-ifbr]').forEach(el=>{ el.onchange=()=>{ const v=el.value===''?null:+el.value; f[el.dataset.ifbr][+el.dataset.i]=v; showRes(); }; });
  document.querySelectorAll('[data-bar]').forEach(el=>{ el.onchange=()=>{ const i=+el.dataset.bar; const set=new Set(f.barriers[i]||[]); el.checked?set.add(el.value):set.delete(el.value); f.barriers[i]=[...set]; }; });
  document.querySelectorAll('[data-tipo]').forEach(el=>{ el.onchange=()=>{ f.types[el.dataset.tipo]=el.checked; showRes(); }; });
  document.querySelectorAll('[data-emb]').forEach(el=>{ el.onchange=()=>{ f.emb[el.dataset.emb]=el.checked; showRes(); }; });
  document.querySelectorAll('[data-aux]').forEach(el=>{ el.onchange=()=>{ f.semAuxilio[el.dataset.aux]=el.checked; }; });
  $('ifbrDate').oninput=e=>{ f.date=e.target.value; }; $('ifbrInformant').oninput=e=>{ f.informant=e.target.value; }; $('ifbrNotes').oninput=e=>{ f.notes=e.target.value; };
  $('ifbrBack').onclick=()=>{ state.view='dashboard'; render(); };
  $('ifbrSave').onclick=async ()=>{
   $('ifbrSave').disabled=true; $('ifbrSave').textContent='Salvando...';
   const payload={...f,updatedAt:new Date().toISOString(),source:'Portaria Interministerial AGU/MPS/MF/SEDH/MP nº 1/2014'};
   const {error}=await supabase.from('submissions').update({ifbr:payload}).eq('id',state.ifbrPatientId);
   if(error){ $('ifbrSave').disabled=false; $('ifbrSave').textContent='Salvar avaliação IFBr-A'; const e=$('ifbrErr'); e.style.display='block'; e.textContent='Não foi possível salvar: '+error.message+' — confira se o comando SQL do IFBr-A foi rodado no Supabase.'; return; }
   const p=state.patients.find(x=>x.id===state.ifbrPatientId); if(p) p.ifbr=payload;
   state.openPatient=state.ifbrPatientId; state.view='dashboard'; render();
  };
 }

 if(state.view!=='custom') stopDictation();
 if(state.view==='custom'){
  const c=state.responsesLocal[CUSTOM_KEY]; const N=c.questions.length; const i=state.customIdx;
  const ta=$('cqOne');
  ta.oninput=()=>{ state.customDraft[i]=ta.value; const e=$('customErr'); if(e&&ta.value.trim()) e.style.display='none'; };
  const showErr=m=>{ const e=$('customErr'); e.style.display='block'; e.textContent=m; };
  $('micBtn') && ($('micBtn').onclick=()=>{
   const btn=$('micBtn');
   if(activeRec && activeRecIdx===i){ stopDictation(); btn.textContent='🎤 Toque aqui para RESPONDER FALANDO'; btn.style.background='#1D6F42'; return; }
   stopDictation();
   const base=ta.value?ta.value.replace(/\s*$/,' '):'';
   const rec=new SpeechRec(); rec.lang='pt-BR'; rec.continuous=true; rec.interimResults=true;
   rec.onresult=ev=>{ let txt=''; for(let k=0;k<ev.results.length;k++){ txt+=ev.results[k][0].transcript; } ta.value=base+txt.trim(); state.customDraft[i]=ta.value; };
   rec.onerror=ev=>{ showErr((ev.error==='not-allowed'||ev.error==='service-not-allowed')?'O microfone não foi liberado. Permita o uso do microfone no navegador, ou escreva a resposta.':'Não foi possível ouvir. Toque de novo no botão verde ou escreva a resposta.'); };
   rec.onend=()=>{ if(activeRec===rec){ activeRec=null; activeRecIdx=null; btn.textContent='🎤 Toque aqui para RESPONDER FALANDO'; btn.style.background='#1D6F42'; } };
   activeRec=rec; activeRecIdx=i; btn.textContent='⏹ Toque aqui para PARAR de gravar'; btn.style.background='#C00000';
   try{ rec.start(); }catch(e){ stopDictation(); btn.textContent='🎤 Toque aqui para RESPONDER FALANDO'; btn.style.background='#1D6F42'; }
  });
  $('customPrevBtn').onclick=()=>{ stopDictation(); if(i===0){ state.view='list'; } else { state.customIdx=i-1; } render(); window.scrollTo&&window.scrollTo(0,0); };
  $('sendOneBtn').onclick=async ()=>{
   stopDictation();
   const val=(ta.value||'').trim();
   if(!val){ ta.style.borderColor='#C00000'; showErr(SpeechRec?'Falta a resposta. Toque no botão verde para falar, ou escreva no quadro.':'Falta a resposta. Escreva no quadro.'); return; }
   const btn=$('sendOneBtn'); btn.disabled=true; btn.textContent='Enviando...';
   const answers=c.questions.map((q,k)=>k===i?val:((c.answers||[])[k]||null));
   const all=answers.every(a=>a&&String(a).trim());
   const updated={...c,answers,answeredAt:all?new Date().toISOString():null};
   const persisted={...state.responsesLocal,[CUSTOM_KEY]:updated};
   const {data,error}=await supabase.rpc('save_submission_responses',{p_id:state.patientId,p_responses:persisted});
   if(error||data===0){ btn.disabled=false; btn.textContent=i===N-1?'✓ Enviar resposta e terminar':'✓ Enviar resposta e ir para a próxima'; showErr('Não foi possível enviar agora. Verifique a internet e toque de novo em "Enviar resposta". O que você escreveu continua aqui.'); return; }
   state.responsesLocal=persisted; state.customDraft[i]=val;
   const nextUnanswered=answers.findIndex((a,k)=>k>i&&!a);
   const firstUnanswered=answers.findIndex(a=>!a);
   if(nextUnanswered>=0||firstUnanswered>=0){ state.customIdx=nextUnanswered>=0?nextUnanswered:firstUnanswered; render(); window.scrollTo&&window.scrollTo(0,0); return; }
   state.customDraft=null; state.customIdx=null;
   const rest=activeKeys(state.assignedKeys).filter(k=>!state.responsesLocal[k]);
   state.view = rest.length ? 'list' : 'thanks'; render(); window.scrollTo&&window.scrollTo(0,0);
  };
 }

 if(state.view==='paused'){ $('resumeBtn').onclick=()=>{ startStep(nextStep()); render(); }; }

 if(state.view==='justDone'){
  const keys = activeKeys(state.assignedKeys);
  const remaining = keys.filter(k=>!state.responsesLocal[k]);
  const next = remaining[0];
  if(next){
   const goNext = ()=>{
    if(justDoneTimer){ clearTimeout(justDoneTimer); justDoneTimer=null; }
    state.qKey = next; state.qIndex = 0;
    const q2 = QUESTIONNAIRES[next];
    const len2 = q2.type==='sections'? q2.data.length : q2.items.length;
    state.qAnswers = new Array(len2).fill(null);
    state.view='instructions'; render();
   };
   $('nextQBtn').onclick = goNext;
   $('seeListBtn').onclick = ()=>{ if(justDoneTimer){ clearTimeout(justDoneTimer); justDoneTimer=null; } state.view='list'; render(); };
   justDoneTimer = setTimeout(goNext, 5000);
  } else {
   justDoneTimer = setTimeout(()=>{ state.customDraft=null; state.customIdx=null; state.view = customPending() ? 'custom' : 'thanks'; render(); }, 2200);
  }
 }

 if(state.view==='adminGate'){
  $('toPatient').onclick = ()=>{ state.authError=''; state.view='landing'; render(); };
  $('pin').oninput = (e)=>{ e.target.value = e.target.value.replace(/[^0-9]/g,''); };
  $('pin').addEventListener('keydown', (e)=>{ if(e.key==='Enter') $('loginBtn').click(); });
  $('loginBtn').onclick = async ()=>{
   const pin = $('pin').value.trim();
   if(!pin){ return; }
   $('loginBtn').disabled = true; $('loginBtn').textContent='Entrando...';
   const err = await authLogin(window.APP_CONFIG.ADMIN_EMAIL, pin);
   if(err){ state.authError = 'PIN incorreto.'; state.view='adminGate'; render(); return; }
   state.authError='';
   state.patients = await dbListAll();
   state.slots = await dbListSlots();
   state.view='dashboard'; render();
  };
 }

 if(state.view==='dashboard'){
  $('logoutBtn').onclick = async ()=>{ await authLogout(); state.view='landing'; render(); };
  $('genDayBtn').onclick = async ()=>{
   const dateStr = $('bulkDate').value;
   if(!dateStr){ $('bulkDate').style.borderColor='#C00000'; return; }
   const existing = new Set((state.slots||[]).map(s=>new Date(s.slot_time).getTime()));
   const rows = generateSlotsForDate(dateStr).filter(d=>!existing.has(d.getTime())).map(d=>({slot_time:d.toISOString(), duration_minutes:10}));
   $('genDayBtn').disabled = true; $('genDayBtn').textContent = 'Gerando...';
   await dbAddSlotsBulk(rows);
   state.slots = await dbListSlots();
   render();
  };
  $('genRangeBtn').onclick = async ()=>{
   const startStr = $('bulkDate').value || new Date().toISOString().slice(0,10);
   const days = Math.max(1, Math.min(30, parseInt($('bulkDays').value)||1));
   const existing = new Set((state.slots||[]).map(s=>new Date(s.slot_time).getTime()));
   let rows = [];
   for(let i=0;i<days;i++){
    const d = new Date(startStr+'T00:00:00');
    d.setDate(d.getDate()+i);
    const ds = d.toISOString().slice(0,10);
    generateSlotsForDate(ds).forEach(dt=>{ if(!existing.has(dt.getTime())) rows.push({slot_time:dt.toISOString(), duration_minutes:10}); });
   }
   $('genRangeBtn').disabled = true; $('genRangeBtn').textContent = 'Gerando...';
   await dbAddSlotsBulk(rows);
   state.slots = await dbListSlots();
   render();
  };
  $('addSlotBtn').onclick = async ()=>{
   const val = $('newSlotTime').value;
   if(!val){ return; }
   $('addSlotBtn').disabled = true;
   await dbAddSlot(new Date(val).toISOString(), 10);
   state.slots = await dbListSlots();
   $('addSlotBtn').disabled = false;
   render();
  };
  document.querySelectorAll('[data-delslot]').forEach(el=>{
   el.onclick = async (e)=>{
    e.stopPropagation();
    if(!confirm('Excluir este horário da agenda?')) return;
    await dbDeleteSlot(el.dataset.delslot);
    state.slots = await dbListSlots();
    render();
   };
  });
  $('markAllBtn').onclick = ()=>{
   document.querySelectorAll('.qcheck-row').forEach(el=>{
    if(el.style.display !== 'none'){ if(!el.querySelector('.qcheck').disabled) el.querySelector('.qcheck').checked = true; }
   });
  };
  $('unmarkAllBtn').onclick = ()=>{
   document.querySelectorAll('.qcheck-row').forEach(el=>{
    if(el.style.display !== 'none'){ el.querySelector('.qcheck').checked = false; }
   });
  };
  $('qSearch').oninput = ()=>{
   const term = $('qSearch').value.trim().toLowerCase();
   let anyVisible = false;
   document.querySelectorAll('.qcheck-row').forEach(el=>{
    const match = !term || el.dataset.search.includes(term);
    el.style.display = match ? 'flex' : 'none';
    if(match) anyVisible = true;
   });
   $('qSearchEmpty').style.display = anyVisible ? 'none' : 'block';
  };
  $('genLinkBtn').onclick = async ()=>{
   const name = $('newName').value.trim();
   if(!name){ $('newName').style.borderColor='#C00000'; return; }
   const checked = Array.from(document.querySelectorAll('.qcheck:checked')).map(el=>el.value).filter(canAdministerInstrument);
   const customQs = ($('customQs').value||'').split('\n').map(s=>s.trim()).filter(Boolean);
   if(!checked.length && !customQs.length){ alert('Selecione ao menos um questionário ou escreva ao menos uma pergunta.'); return; }
   $('genLinkBtn').disabled = true; $('genLinkBtn').textContent = 'Gerando...';
   let id;
   try{ id = await dbCreateAssignment(name, $('newPhone').value.trim(), checked, customQs); }
   catch(e){ alert(e.message); $('genLinkBtn').disabled = false; $('genLinkBtn').textContent = 'Gerar link'; return; }
   $('customQs').value='';
   const link = window.location.origin + window.location.pathname + '?p=' + id;
   $('linkResult').style.display = 'block';
   $('linkText').textContent = link;
   $('genLinkBtn').disabled = false; $('genLinkBtn').textContent = 'Gerar link';
   state.patients = await dbListAll();
  };
  $('copyLinkBtn') && ($('copyLinkBtn').onclick = ()=>{
   navigator.clipboard.writeText($('linkText').textContent).then(()=>{
    $('copyLinkBtn').textContent = 'Copiado ✓';
    setTimeout(()=>{ if($('copyLinkBtn')) $('copyLinkBtn').textContent='Copiar link'; }, 2000);
   });
  });
  $('refreshBtn').onclick = async ()=>{
   $('refreshBtn').textContent='Atualizando...';
   state.patients = await dbListAll();
   state.slots = await dbListSlots();
   render();
  };
  $('search').oninput = (e)=>{ state._search = e.target.value; render(); };
  document.querySelectorAll('[data-toggle]').forEach(el=>{
   el.onclick = (e)=>{ if(e.target.dataset.del) return; const id = el.dataset.toggle; state.openPatient = state.openPatient===id?null:id; render(); };
  });
  document.querySelectorAll('[data-del]').forEach(el=>{
   el.onclick = async (e)=>{
    e.stopPropagation();
    if(!confirm('Excluir todas as respostas deste paciente?')) return;
    await dbDelete(el.dataset.del);
    state.patients = await dbListAll();
    render();
   };
  });
  document.querySelectorAll('[data-toggledetail]').forEach(el=>{
   el.onclick = (e)=>{
    e.stopPropagation();
    const key = el.dataset.toggledetail;
    state.openDetails[key] = !state.openDetails[key];
    render();
   };
  });
  document.querySelectorAll('[data-ifbr-open]').forEach(el=>{ el.onclick=(e)=>{ e.stopPropagation(); const p=state.patients.find(x=>x.id===el.dataset.ifbrOpen); state.ifbrPatientId=el.dataset.ifbrOpen; state.ifbrDraft=JSON.parse(JSON.stringify((p&&p.ifbr)||ifbrEmpty())); ['own','ss','mp'].forEach(k=>{ if(!Array.isArray(state.ifbrDraft[k])||state.ifbrDraft[k].length!==41) state.ifbrDraft[k]=Array(41).fill(null); }); if(!Array.isArray(state.ifbrDraft.barriers)) state.ifbrDraft.barriers=Array.from({length:41},()=>[]); ['types','emb','semAuxilio'].forEach(k=>{ state.ifbrDraft[k]=state.ifbrDraft[k]||{}; }); state.view='ifbr'; render(); window.scrollTo&&window.scrollTo(0,0); }; });
  document.querySelectorAll('[data-copyreport]').forEach(el=>{
   el.onclick = (e)=>{
    e.stopPropagation();
    const p = state.patients.find(pp=>pp.id===el.dataset.copyreport);
    if(!p) return;
    navigator.clipboard.writeText(buildReportText(p)).then(()=>{
     const original = el.textContent;
     el.textContent = 'Copiado ✓';
     setTimeout(()=>{ el.textContent = original; }, 2000);
    });
   };
  });
  document.querySelectorAll('[data-downloadreport]').forEach(el=>{
   el.onclick = (e)=>{
    e.stopPropagation();
    const p = state.patients.find(pp=>pp.id===el.dataset.downloadreport);
    if(!p) return;
    const text = buildReportText(p);
    const blob = new Blob([text], {type:'text/plain;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'avaliacao-'+p.name.trim().toLowerCase().replace(/[^a-z0-9]+/gi,'-')+'.txt';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
   };
  });
 }
}

/* ---------- Inicialização: se já houver sessão salva, pula direto pro painel ---------- */
window.addEventListener?.('beforeunload',e=>{if(state.view==='wizard'&&state.qAnswers.some(isAnswered)){e.preventDefault();e.returnValue='';}});
(async function init(){
 const params = new URLSearchParams(window.location.search);
 const pid = params.get('p');
 if(pid){
  const row = await dbGetAssignment(pid);
  if(!row){ state.view='invalidLink'; render(); return; }
  state.patientId = pid;
  state.patientName = row.name;
  state.assignedKeys = Array.isArray(row.assigned) ? row.assigned : null;
  state.responsesLocal = row.responses || {};
  state.view = 'list';
  render();
  return;
 }
 const user = await authCurrentUser();
 if(user){
  state.patients = await dbListAll();
  state.slots = await dbListSlots();
  state.view='dashboard';
 }
 render();
})();

})();
