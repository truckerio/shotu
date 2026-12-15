import { mkdir,mkdtemp,writeFile,readFile,rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AuthError } from '../../auth/errors.js';
import { workbookNumber, writeReportWorkbook } from '../../print/report-workbook.js';
function cell(value) {let text=String(value ?? ''); if (/^[\s\u0000-\u001f]*[=+\-@]/.test(text)) text="'"+text; return '"'+text.replaceAll('"','""')+'"';}
function escape(value){return String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');}
function lines(report) {
 const scope=report.scope || {}; const period=scope.period || {};
 const result=[[report.title],['Company',scope.companyName],['Locations',(scope.locations || []).map(x=>x.name).join(', ')],['Period',period.from,period.to],['Timezone',scope.timezone],['Currency',scope.currency],['As of',report.asOf]];
 for(const metric of report.metrics || []) result.push([metric.label,metric.value,metric.unit || metric.currency]);
 for(const chart of report.charts || []) {result.push([], [chart.title], ['Label','Value','Unit']); for(const point of chart.points || []) result.push([point.label,point.value,chart.currency || chart.unit]);}
 for(const table of report.tables || []) {result.push([], [table.title],table.columns.map(c=>c.label)); for(const row of table.rows || []) result.push(table.columns.map(c=>row[c.id]));}
 for(const notice of report.notices || []) result.push(['Notice',notice]);
 for(const source of report.sources || []) result.push(['Source',source.label]);
 return result;
}
export function askReportCsv(report){return lines(report).map(row=>row.map(cell).join(',')).join('\r\n')+'\r\n';}

export async function askReportFile(report, format, dependencies, version) {
 if (format === 'csv') return Buffer.from(askReportCsv(report), 'utf8');
 if (format === 'pdf') return askReportPdf(report, dependencies);
 const scope = report.scope || {};
 const summary = [
  [report.title], ['Company', scope.companyName], ['Shops', (scope.locations || []).map(location => location.name).join(', ')],
  ['From', scope.period?.from], ['To', scope.period?.to], ['Timezone', scope.timezone], ['Currency', scope.currency],
  ['As of', report.asOf],
  ...(scope.comparisonPeriod ? [['Comparison from', scope.comparisonPeriod.from], ['Comparison to', scope.comparisonPeriod.to]] : []),
  ...(scope.family ? [['Part family', scope.family]] : []),
  ...(scope.assetType ? [['Asset type', scope.assetType]] : []),
  ...(version ? [['Version', version]] : []),
  [],
  ['Measure', 'Value', 'Unit', 'Currency'],
  ...(report.metrics || []).map(metric => [metric.label, workbookNumber(metric.value), metric.unit, metric.currency]),
  ...(report.notices || []).map(notice => ['Notice', notice]),
  ...(report.sources || []).map(source => ['Source', source.label]),
 ];
 const reportTables = report.tables || [];
 const tables = reportTables.map(table => ({
  title: table.title,
  headings: table.columns.map(column => column.label),
  rows: (table.rows || []).map(row => table.columns.map(column => {
   const value = row[column.id];
   return ['money', 'quantity', 'number'].includes(column.format) ? workbookNumber(value) : value == null ? null : String(value);
  })),
 }));
 for (const chart of report.charts || []) {
  if (reportTables.some(table => table.id === chart.id)) continue;
  tables.push({
   title: chart.title,
   headings: ['Label', 'Value', 'Unit', 'Currency'],
   rows: (chart.points || []).map(point => [point.label, workbookNumber(point.value), chart.unit, chart.currency]),
  });
 }
 return writeReportWorkbook(summary, tables);
}
export async function askReportPdf(report,{renderHtmlToPdf,tempDir=tmpdir()}={}) {
 if(typeof renderHtmlToPdf!=='function') throw new AuthError(503,'ASK_EXPORT_UNAVAILABLE','PDF export is unavailable.');
 let dir;
 try {
  await mkdir(tempDir,{recursive:true});
  dir=await mkdtemp(join(tempDir,'ask-report-')); const html=join(dir,'report.html'); const pdf=join(dir,'report.pdf');
  const scope=report.scope || {}; const period=scope.period || {};
  const scopeText=[scope.companyName,(scope.locations || []).map(location=>location.name).join(', '),[period.from,period.to].filter(Boolean).join(' to '),scope.timezone,scope.currency].filter(Boolean).map(escape).join(' · ');
  const metrics=(report.metrics || []).map(metric=>`<div><strong>${escape(metric.label)}</strong>: ${escape(metric.value)} ${escape(metric.unit || metric.currency)}</div>`).join('');
  const tables=(report.tables || []).map(table=>`<section><h2>${escape(table.title)}</h2><table><thead><tr>${table.columns.map(column=>`<th>${escape(column.label)}</th>`).join('')}</tr></thead><tbody>${(table.rows || []).map(row=>`<tr>${table.columns.map(column=>`<td>${escape(row[column.id])}</td>`).join('')}</tr>`).join('')}</tbody></table></section>`).join('');
  const chartTables=(report.charts || []).filter(chart=>!(report.tables || []).some(table=>table.id===chart.id)).map(chart=>`<section><h2>${escape(chart.title)}</h2><table><thead><tr><th>Label</th><th>Value</th><th>Unit</th></tr></thead><tbody>${(chart.points || []).map(point=>`<tr><td>${escape(point.label)}</td><td>${escape(point.value)}</td><td>${escape(chart.currency || chart.unit)}</td></tr>`).join('')}</tbody></table></section>`).join('');
  const notes=[...(report.notices || []).map(notice=>`<div>${escape(notice)}</div>`),...(report.sources || []).map(source=>`<div>Source: ${escape(source.label)}</div>`)].join('');
  const markup=`<!doctype html><html><head><meta charset="utf-8"><title>Report</title><style>@page{margin:15mm}body{font:10px sans-serif;color:#222}h1{font-size:18px;margin:0 0 5px}h2{font-size:12px;margin:12px 0 4px;break-after:avoid}header{margin-bottom:10px}.scope,.notes{font-size:9px;line-height:1.3}.notes{margin-top:8px;break-inside:avoid}table{border-collapse:collapse;width:100%;font-size:9px}thead{display:table-header-group}tr{break-inside:avoid}th,td{border-bottom:1px solid #ccc;padding:3px;text-align:left;vertical-align:top}</style></head><body><header><h1>${escape(report.title)}</h1><div class="scope">${scopeText}</div><div class="scope">As of ${escape(report.asOf)}</div></header>${metrics}${tables}${chartTables}<footer class="notes">${notes}</footer></body></html>`;
  await writeFile(html,markup,{mode:0o600});
  await renderHtmlToPdf(html,pdf); const bytes=await readFile(pdf); if(bytes.subarray(0,5).toString()!=='%PDF-') throw new AuthError(503,'ASK_EXPORT_UNAVAILABLE','PDF export is unavailable.'); return bytes;
 } catch {throw new AuthError(503,'ASK_EXPORT_UNAVAILABLE','PDF export is unavailable.');}
 finally {if(dir) await rm(dir,{recursive:true,force:true}).catch(()=>{});}
}
