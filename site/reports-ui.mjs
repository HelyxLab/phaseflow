/** Host-owned local report controller. Does not import analytics or access the network. */
export const REPORT_FORMATS = Object.freeze(['html', 'json', 'csv', 'pdf', 'zip']);
const HTML_LIMIT=2*1024*1024, NODE_LIMIT=6400, DEPTH_LIMIT=24;
const NS='http://www.w3.org/1999/xhtml';
const readable=new Set('main article section header footer aside h1 h2 h3 h4 h5 h6 p dl dt dd ul ol li pre code blockquote strong b em i small sup sub time span div br hr table thead tbody tfoot caption tr th td'.split(' '));
const forbidden=new Set('script style template iframe frame object embed applet link meta base img image svg math form input select textarea button progress meter audio video source track canvas noscript portal'.split(' '));
const clampUs=(ms) => typeof ms==='number'&&Number.isFinite(ms)&&ms>=0&&Number.isSafeInteger(Math.round(ms*1000)) ? Math.round(ms*1000) : 0;
const seconds=(us)=>((us/1_000_000).toFixed(6)).replace(/(?:\.0+|(\.\d+?)0+)$/, '$1');
const safeStr=(v)=>typeof v==='string'?v:'';
function amountUs(value) {
  const match=/^(?:(\d{1,12})(?:\.(\d{0,6}))?|\.(\d{1,6}))$/.exec(String(value).trim());
  if(!match)return NaN;
  const total=Number(match[1]||0)*1_000_000+Number((match[2]||match[3]||'').padEnd(6,'0'));
  return Number.isSafeInteger(total)?total:NaN;
}
export function resolveReportSelection(kind, values, durationMs) {
  const max=clampUs(durationMs);
  if(kind==='session')return {request:{kind}};
  if(kind!=='interval'&&kind!=='compare')return {error:'Choose a report scope.'};
  const range=(name)=>{
    const start=amountUs(values?.[`${name}Start`]), end=amountUs(values?.[`${name}End`]);
    if(!Number.isFinite(start)||!Number.isFinite(end))return {error:'Enter a start and end in elapsed seconds (up to six decimal places).'};
    if(start>=end)return {error:'Each end must be after its start.'};
    if(end>max)return {error:'Choose an interval within the recording duration.'};
    return {start,end};
  };
  const first=range('first');if(first.error)return first;
  const toMs=({start,end})=>({startMs:start/1000,endMs:end/1000});
  if(kind==='interval')return {request:{kind,first:toMs(first)}};
  const second=range('second');if(second.error)return second;
  if(first.start<second.end&&second.start<first.end)return {error:'Choose two periods that do not overlap.'};
  return {request:{kind,first:toMs(first),second:toMs(second)}};
}
function node(doc,tag,cls,text='',attrs={}) {
  const n=doc.createElement(tag);
  if(cls)n.className=cls;
  if(text)n.textContent=text;
  for(const [a,v] of Object.entries(attrs))n.setAttribute(a,v);
  return n;
}
function put(n,v){if(n.textContent!==v)n.textContent=v;}
function setFlags(n,flags){for(const [key,value] of Object.entries(flags))if(n[key]!==value)n[key]=value;}
export function appendInertReport(target, raw) {
  const doc=target.ownerDocument,fragment=doc.createDocumentFragment();
  if(typeof raw!=='string'||!raw) {target.replaceChildren();return;}
  // Parse only into inert template contents. No host-managed HTML is inserted directly.
  const input=doc.createElement('template');
  if(raw.length>HTML_LIMIT){
    target.replaceChildren(node(doc,'p','pf-rpt-warning','This report is too large for the embedded preview. Download a supported format for the full report.'));
    return;
  }
  input.innerHTML=raw;
  let used=0,truncated=false;
  function copy(from,to,depth) {
    if(depth>DEPTH_LIMIT||used>=NODE_LIMIT){truncated=true;return;}
    if(from.nodeType===3) {
      used++;to.append(doc.createTextNode(from.data));return;
    }
    if(from.nodeType!==1||from.namespaceURI!==NS)return;
    const tag=from.localName;
    if(forbidden.has(tag)||tag==='head'||tag==='title')return;
    if(!readable.has(tag)) {
      for(const child of from.childNodes){if(used>=NODE_LIMIT){truncated=true;break;} copy(child,to,depth+1);}
      return;
    }
    used++;
    const safe=node(doc,tag,tag==='article'?'pf-rpt-paper-section':'');
    if(tag==='th'||tag==='td'){
      for(const attr of ['colspan','rowspan']){
        const rawSpan=from.getAttribute(attr);
        if(rawSpan&&/^\d{1,2}$/.test(rawSpan)&&Number(rawSpan)>0&&Number(rawSpan)<=48)safe.setAttribute(attr,rawSpan);
      }
      const scope=from.getAttribute('scope');
      if(tag==='th'&&['row','col','rowgroup','colgroup'].includes(scope))safe.setAttribute('scope',scope);
    }
    if(tag==='table'){
      const wrap=node(doc,'div','pf-rpt-table-wrap');
      wrap.append(safe);to.append(wrap);
    } else to.append(safe);
    for(const child of from.childNodes){if(used>=NODE_LIMIT){truncated=true;break;} copy(child,safe,depth+1);}
  }
  for(const child of input.content.childNodes){if(used>=NODE_LIMIT){truncated=true;break;} copy(child,fragment,0);}
  if(truncated)fragment.append(node(doc,'p','pf-rpt-warning','Preview shortened. Download a supported format for the full report.'));
  target.replaceChildren(fragment);
}
/** Label simple generated tables for their narrow, row-by-row preview.
 * This runs on the already-generated safe DOM only, never the export or print tree. */
function prepareReportPreview(preview){
  const doc=preview.ownerDocument;
  for(const table of preview.querySelectorAll('table')){
    const headers=[...(table.tHead?.rows[0]?.cells??[])];
    const bodies=[...table.tBodies];
    if(headers.length<3||table.tHead.rows.length!==1||!bodies.length||
       headers.some(h=>h.localName!=='th'||h.colSpan!==1)||table.tFoot)continue;
    const rows=bodies.flatMap(section=>[...section.rows]);
    if(rows.some(row=>!(row.cells.length===headers.length&&[...row.cells].every(cell=>cell.localName==='td'&&cell.colSpan===1&&cell.rowSpan===1))&&
       !(row.cells.length===1&&row.cells[0].colSpan===headers.length)))continue;
    table.classList.add('pf-rpt-labeled-table');
    table.setAttribute('role','table');
    table.tHead.setAttribute('role','rowgroup');
    table.tHead.rows[0].setAttribute('role','row');
    for(const header of headers)header.setAttribute('role','columnheader');
    for(const section of bodies)section.setAttribute('role','rowgroup');
    for(const row of rows){
      row.setAttribute('role','row');
      for(const [index,cell] of [...row.cells].entries()){
        cell.setAttribute('role','cell');
        if(cell.colSpan===1)cell.prepend(node(doc,'span','pf-rpt-cell-label',headers[index].textContent,{'aria-hidden':'true'}));
      }
    }
  }
}
const initial={durationMs:0,available:false,busy:false,status:'',previewHtml:'',summary:'',formats:[]};
export function mountReports(root, callbacks={}) {
  if(!root?.ownerDocument)throw new TypeError('Reports requires a DOM container');
  const doc=root.ownerDocument,el=(...args)=>node(doc,...args);
  const outer=el('div','pf-reports'), head=el('div','pf-rpt-head');
  const title=el('div','pf-rpt-title');
  const origin=el('span','pf-rpt-origin','No capture selected');
  title.append(el('h3','','Recording reports'));
  head.append(title,origin);
  const intro=el('p','pf-rpt-intro','Choose the part of the recording to investigate, then preview a report.');
  const source=el('p','pf-rpt-source');
  const limits=el('p','pf-rpt-limits','Reports describe retained observations and time measured by this browser.');
  const controls=el('form','pf-rpt-form','',{novalidate:''});
  const scopeWrap=el('label','pf-rpt-scope','Report scope');
  const scope=el('select','','',{'data-report-scope':'true'});
  for(const [value,label] of [['session','Full session'],['interval','One interval'],['compare','Compare two periods']])
    scope.append(el('option','',label,{value}));
  scopeWrap.append(scope);
  const variantWrap=el('label','pf-rpt-scope','Report type');
  const variant=el('select','','',{'data-report-variant':'true'});
  for(const [value,label] of [['full','Full Investigation Report'],['brief','Investigation Brief'],['visual-story','Visual Story']])
    variant.append(el('option','',label,{value}));
  variantWrap.append(variant);
  const editionWrap=el('label','pf-rpt-scope','PDF / HTML edition');
  const edition=el('select','','',{'data-report-edition':'true'});
  for(const [value,label] of [['light','Light Edition'],['dark','Dark Edition']])
    edition.append(el('option','',label,{value}));
  editionWrap.append(edition);
  const numberingWrap=el('label','pf-rpt-scope','Numbered pages (Firefox)');
  const numbering=el('input','','',{type:'checkbox','data-report-numbered':'true'});
  numberingWrap.prepend(numbering);numberingWrap.hidden=!doc.defaultView.CSS.supports("-moz-appearance","none");

  const appendixWrap=el('label','pf-rpt-scope','Include technical appendix in PDF');
  const appendix=el('input','','',{type:'checkbox','data-report-appendix':'true',checked:''});
  appendixWrap.prepend(appendix);
  const typeHelp=el('p','pf-rpt-duration');
  const typeNotes={
    full:'Findings, interpretation and methods, followed by exact records in the appendix.',
    brief:'Main findings and evidence limits in about a minute.',
    'visual-story':'An illustrated explanation of the selected evidence.'
  };

  const range=el('div','pf-rpt-ranges');
  function period(key,heading){
    const fieldset=el('fieldset','pf-rpt-period');
    fieldset.append(el('legend','',heading));
    const inputs=el('div','pf-rpt-range-inputs');
    const make=(edge)=>{
      const label=el('label','',`${edge==='start'?'Start':'End'} (seconds)`);
      const input=el('input','','',{type:'number',min:'0',step:'0.000001',inputmode:'decimal','data-report-field':`${key}-${edge}`});
      label.append(input);inputs.append(label);return input;
    };
    const start=make('start'),end=make('end');
    fieldset.append(inputs);range.append(fieldset);
    return {fieldset,start,end};
  }
  const first=period('first','Period A'),second=period('second','Period B');
  const validation=el('p','pf-rpt-validation','',{role:'status'});
  const generate=el('button','pf-rpt-generate primary','Generate report',{type:'submit','data-report-action':'generate'});
  const duration=el('p','pf-rpt-duration');
  const scopeRow=el('div','pf-rpt-scope-row');scopeRow.append(scopeWrap,variantWrap,editionWrap,numberingWrap,appendixWrap,duration);
  const submitRow=el('div','pf-rpt-submit');submitRow.append(validation,generate);
  controls.append(scopeRow,typeHelp,range,submitRow);
  const message=el('p','pf-rpt-status','',{role:'status','aria-live':'polite','aria-atomic':'true'});
  const caption=el('p','pf-rpt-summary');
  const previewSection=el('section','pf-rpt-preview-frame');
  const preview=el('div','pf-rpt-preview');
  const previewHeading=el('div','pf-rpt-preview-head');
  const exports=el('div','pf-rpt-formats','',{role:'group','aria-label':'Export report'});
  const formatButtons=Object.fromEntries(REPORT_FORMATS.map((f)=>[f,el('button','','pdf'===f?'PDF / Print':f.toUpperCase(),
    {type:'button','data-report-action':f,'aria-label':`Export report as ${f==='pdf'?'PDF / Print':f.toUpperCase()}`})]));
  exports.append(...Object.values(formatButtons));
  previewHeading.append(el('h3','','Preview'),exports);
  previewSection.append(previewHeading,caption,preview);
  outer.append(head,intro,source,limits,controls,message,previewSection);
  root.replaceChildren(outer);
  let state={...initial}, requested=null, rendered=null, previousPreview=null, dirtyRange=false;
  const binders=[];
  const listen=(n,event,fn)=>{n.addEventListener(event,fn);binders.push(()=>n.removeEventListener(event,fn));};
  const values=()=>({firstStart:first.start.value,firstEnd:first.end.value,secondStart:second.start.value,secondEnd:second.end.value});
  const select=()=>{
    const selection=resolveReportSelection(scope.value,values(),state.durationMs);
    return selection.request?{request:{...selection.request,variant:variant.value,edition:edition.value}}:selection;
  };
  const signature=(choice)=>JSON.stringify(choice?.request ?? null);
  function defaults() {
    const max=clampUs(state.durationMs),mid=Math.floor(max/2);
    first.start.value='0';first.end.value=seconds(scope.value==='compare'?mid:max);
    second.start.value=seconds(mid);second.end.value=seconds(max);
    for(const field of [first.start,first.end,second.start,second.end])field.max=seconds(max);
  }
  function render(){
    const usable=!!state.available&&!state.busy;
    const selection=select();
    const signatureNow=signature(selection);
    const stale=!!rendered&&rendered!==signatureNow;
    put(origin,safeStr(state.origin)||'No capture selected');
    put(source,safeStr(state.sourceLabel));
    source.hidden=!source.textContent;
    put(duration,state.available?`Recording duration: ${seconds(clampUs(state.durationMs))} s`:'Open or complete a recording to generate a report.');
    appendixWrap.hidden=variant.value!=='full';
    appendix.disabled=!usable;
    put(typeHelp,typeNotes[variant.value]);
    range.hidden=scope.value==='session'; second.fieldset.hidden=scope.value!=='compare';
    first.fieldset.disabled=!usable;second.fieldset.disabled=!usable;scope.disabled=!usable;variant.disabled=edition.disabled=!usable;
    put(validation,state.available&&selection.error?selection.error:'');
    validation.hidden=!validation.textContent;
    generate.disabled=!(usable&&selection.request&&typeof callbacks.onGenerate==='function');
    put(generate,state.busy?'Generating…':'Generate report');
    put(message,safeStr(state.status)||(stale?'Selection changed. Generate another report before exporting.':''));
    let previewHtml=safeStr(state.previewHtml);
    if(previewHtml!==previousPreview) {
      if(previewHtml&&typeof callbacks.onPreview==="function")callbacks.onPreview(preview,previewHtml);
      else appendInertReport(preview,previewHtml);
      if(previewHtml)prepareReportPreview(preview);
      previousPreview=previewHtml;
    }
    previewSection.hidden=!previewHtml;
    put(caption,[safeStr(state.summary),stale?'Preview is from the previous selection.':''].filter(Boolean).join(' '));
    caption.hidden=!caption.textContent;
    const formats=Array.isArray(state.formats)?state.formats:[];
    for(const [f,btn] of Object.entries(formatButtons)){
      btn.disabled=!usable||!previewHtml||stale||!formats.includes(f)||typeof callbacks.onExport!=='function';
    }
  }
  listen(variant,'change',render);listen(edition,'change',render);
  listen(scope,'change',()=>{dirtyRange=false;defaults();render();});
  for(const field of [first.start,first.end,second.start,second.end])listen(field,'input',()=>{dirtyRange=true;render();});
  listen(controls,'submit',(event)=>{
    event.preventDefault();
    const selection=select();
    if(generate.disabled||!selection.request)return;
    requested=signature(selection);
    callbacks.onGenerate(selection.request);
  });
  for(const [f,btn] of Object.entries(formatButtons))listen(btn,'click',()=>{if(!btn.disabled)callbacks.onExport(f,{numbered:numbering.checked,appendix:appendix.checked});});
  defaults();render();
  return {
    update(patch={}) {
      const oldDuration=clampUs(state.durationMs), oldRevision=state.reportRevision;
      const finished=!!state.busy&&patch.busy===false;
      const changedSource=Object.hasOwn(patch,'sessionKey')&&patch.sessionKey!==state.sessionKey;
      if(changedSource) {
        state={...initial,...patch};requested=rendered=null;scope.value='session';variant.value='full';edition.value='light';dirtyRange=false;
      } else state={...state,...patch};
      if(changedSource||oldDuration!==clampUs(state.durationMs)&&!dirtyRange)defaults();
      else if(dirtyRange)for(const field of [first.start,first.end,second.start,second.end])field.max=seconds(clampUs(state.durationMs));
      if(Object.hasOwn(patch,'previewHtml')) {
        const fresh=safeStr(patch.previewHtml);
        if(!fresh)rendered=requested=null;
        else if(fresh!==previousPreview||changedSource||finished||state.reportRevision!==oldRevision){
          rendered=requested??signature(select());
          requested=null;
        }
      }
      render();
    },
    destroy() {for(const off of binders.splice(0))off();outer.remove();},
  };
}
