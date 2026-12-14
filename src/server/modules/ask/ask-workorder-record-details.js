import { AuthError } from '../../auth/errors.js';
import { protectedWorkorderDetail } from '../workorders/workorder-module-runtime.service.js';

const modules=['concern','diagnosisRepair','parts'];
const readable=new Set(['read','write','required']);
const partLimit=100;
const notFound=()=>new AuthError(404,'ASK_NOT_FOUND','Workorder details are unavailable.');
const states={installed:'Installed',installed_pending_approval:'Installed, pending approval',consumed:'Used',reserved:'Reserved (not used)',picked:'Picked (not used)',released:'Released (not used)',reversed:'Reversed'};
function dataFor(detail,key) {
  return readable.has(detail.moduleAccess?.[key]?.access) && readable.has(detail.modules?.[key]?.access)
    ? detail.modules[key].data : null;
}
async function readProtected(id,scope,context,dependencies) {
  const detail=await (dependencies.readWorkorderDetails || protectedWorkorderDetail)(context,id);
  const workorder=detail?.workorder;
  if (!workorder || workorder.id!==id || workorder.companyId!==scope.companyId || !scope.locationIds?.includes(workorder.locationId)) throw notFound();
  return detail;
}
function quantity(value) {
  const text=typeof value==='string' ? value.trim() : typeof value==='number' && Number.isFinite(value) ? String(value) : '';
  return /^\d+(?:\.\d+)?$/.test(text) ? text : null;
}

// Record lookup supplies only a selected workorder ID. Lists keep their cheap
// summary reader instead of loading every job's parts and module decisions.
export async function readAskWorkorderRecordDetails(workorderId,scope,context,dependencies={}) {
  const detail=await readProtected(workorderId,scope,context,dependencies);
  const tables=[],notices=[],detailModules=[];
  let shortened=false;
  const text=(value,max=2000)=>{
    if(typeof value!=='string' || !value.trim()) return null;
    const clean=value.trim();if(clean.length>max) shortened=true;
    return clean.slice(0,max);
  };
  const notes=[];
  for(const [key,fields] of [['concern',[['concern','Repair request']]],['diagnosisRepair',[['diagnosis','Diagnosis'],['workPerformed','Work performed']]]]) {
    const data=dataFor(detail,key);if(!data) continue;
    detailModules.push(key);
    for(const [field,label] of fields) {
      const value=text(data[field]);if(value) notes.push({id:field,item:label,details:value});
    }
  }
  if(notes.length) tables.push({id:'workorder_service',title:'Recorded service',columns:[{id:'item',label:'Section'},{id:'details',label:'Details'}],rows:notes});
  const parts=dataFor(detail,'parts');
  if(parts) {
    detailModules.push('parts');
    const serial=Array.isArray(parts.installedSerializedParts)?parts.installedSerializedParts:[];
    const aggregate=Array.isArray(parts.aggregatePartUsages)?parts.aggregatePartUsages:[];
    const evidence=[...serial.map(row=>({row,serialized:true})),...aggregate.map(row=>({row,serialized:false}))];
    const rows=evidence.slice(0,partLimit).map(({row,serialized},index)=>({
      id:String(index),part:text(row.partNumber,240),description:text(row.description,500),serial:serialized?text(row.serialNumber,240):null,
      quantity:quantity(serialized?row.quantity:row.effectiveQuantity),unit:text(row.uomCode,32),status:Object.hasOwn(states,row.status)?states[row.status]:'Unknown status',repair:text(row.repairOrder),
    }));
    if(rows.length) tables.push({id:'workorder_parts',title:'Recorded part usage',columns:[
      {id:'part',label:'Part'},{id:'description',label:'Description'},{id:'serial',label:'Serial'},
      {id:'quantity',label:'Quantity'},{id:'unit',label:'Unit'},{id:'status',label:'Status'},{id:'repair',label:'Work performed'},
    ],rows});
    if(evidence.length>partLimit) notices.push(`Showing the first ${partLimit} recorded part usage entries. Open the workorder for the complete visible list.`);
  }
  if(shortened) notices.push('Long workorder text was shortened. Open the workorder for the complete visible notes.');
  if(!tables.length) notices.push('No service notes or inventory usage are recorded in the workorder sections available to you.');
  return {tables,notices,detailModules};
}

// Persist this module list with the record access metadata. Every saved report,
// history read and export must recheck it before serving the stored detail.
export async function authorizeAskWorkorderRecordDetails(workorderId,detailModules,scope,context,dependencies={}) {
  if(!Array.isArray(detailModules) || detailModules.length>modules.length || new Set(detailModules).size!==detailModules.length
    || detailModules.some(key=>!modules.includes(key))) throw notFound();
  const detail=await readProtected(workorderId,scope,context,dependencies);
  if(detailModules.some(key=>!dataFor(detail,key))) throw notFound();
}
