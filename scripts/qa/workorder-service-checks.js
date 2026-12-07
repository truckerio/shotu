import assert from 'node:assert/strict';
export async function checkCompletedWorkorder(page,{base,workorderId,expectService=true}) {
 await page.goto(`${base}/?workorder=${workorderId}`);
 await page.locator('.used-parts-one-page-table').waitFor();
 const table=page.locator('.used-parts-one-page-table');
 assert.equal(await table.locator('input:visible,textarea:visible').count(),0,'Completed parts and labor must show text, not disabled form fields');
 assert.equal(await table.getByRole('button',{name:/Choose labor product|Remove labor selection/}).count(),0);
 await page.getByText('Invoice total',{exact:true}).waitFor();
 assert.equal(await page.getByText('Estimated parts & labor',{exact:true}).count(),0);
 await page.getByRole('tab',{name:'Documents',exact:true}).click();
 await page.getByRole('table',{name:'Invoice line items',exact:true}).waitFor();
 if(expectService){
   await page.goto(`${base}/?workorder=${workorderId}&section=service`);
   const service=page.getByRole('tab',{name:'Service',exact:true});
   await service.waitFor();
   assert.equal(await service.getAttribute('aria-selected'),'true','Service deep link must open the supporting pane');
   await page.getByRole('button',{name:'Plan service',exact:true}).waitFor();
 }
}
export async function checkLegacyMaintenance(page,{base,workorderId}){
 await page.goto(`${base}/?workorder=${workorderId}`);
 await page.locator('.detail-context-bar').waitFor();
 const service=page.getByRole('tab',{name:'Service',exact:true});
 if(await service.count())await service.click();
 await page.getByRole('region',{name:'Maintenance to review',exact:true}).waitFor();
 await page.getByText('Small air leak at fitting.',{exact:true}).waitFor();
}
