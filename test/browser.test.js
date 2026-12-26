import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { connect, target } from '../app/database.js';
import { request, serve } from './studio-fixture.js';

test('Studio workflow in Chrome with real SQL Server', {timeout:120000}, async () => {
  assert.match(target(),/^TechHealth_Test_/);
  const app = await serve();
  const browser = await chromium.launch({executablePath:process.env.TH_CHROME ?? '/usr/bin/google-chrome',headless:true});
  const page = await browser.newPage({viewport:{width:1440,height:960}});
  page.setDefaultTimeout(10000);
  console.log(`Chrome ${browser.version()}`);
  const errors = [];
  page.on('pageerror',error => errors.push(error.message));
  const evidence = process.env.TH_SCREENSHOTS ?? 'evidence';
  await mkdir(evidence,{recursive:true});
  const screenshot = async name => {
    await page.evaluate(() => window.scrollTo(0,0));
    return page.screenshot({path:`${evidence}/${name}.jpg`,quality:86,animations:'disabled'});
  };
  const heading = text => page.getByRole('heading',{name:text,exact:true}).waitFor();
  const navigation = text => page.getByRole('navigation').getByRole('link',{name:text,exact:true}).click();
  const login = async (username,password) => {
    await page.getByLabel('Username').fill(username);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button',{name:'Sign in'}).click();
  };
  let admin;
  try {
    await page.goto(app.origin);
    await login('operator',app.operator);
    await heading('Overview');
    await page.getByRole('heading',{name:'Last reconciled load'}).waitFor();
    await screenshot('01-overview');

    await navigation('Schema Explorer');
    await heading('Schema Explorer');
    await page.getByRole('button',{name:'oltp.Service_Tickets',exact:true}).click();
    await page.getByRole('heading',{name:'oltp.Service_Tickets',exact:true}).waitFor();
    assert.ok(await page.getByText('oltp.Service_Tickets (device_id, user_id) references oltp.Devices (device_id, user_id)').isVisible());
    await page.getByLabel('Schema',{exact:true}).selectOption('dw');
    await page.getByRole('button',{name:'dw.FactSales',exact:true}).click();
    await page.getByRole('img',{name:/Physical foreign keys for dw.FactSales/}).waitFor();
    await screenshot('02-schema');

    await navigation('Tables');
    await heading('Tables');
    const picker = page.getByLabel('Table or view',{exact:true});
    await picker.selectOption('oltp.GeoLocation');
    await page.getByRole('cell',{name:'Aster Bay',exact:true}).waitFor();
    await page.getByRole('button',{name:'Create row'}).click();
    let modal = page.getByRole('dialog');
    await modal.getByLabel('city').fill('Aster Bay');
    await modal.getByLabel('state').fill('Northbank');
    await modal.getByLabel('country').fill('Exampleland');
    await modal.getByRole('button',{name:'Save row'}).click();
    await modal.getByRole('alert').filter({hasText:'already uses this key'}).waitFor();
    await modal.getByLabel('city').fill('Fixture Ridge');
    await modal.getByRole('button',{name:'Save row'}).click();
    const fixture = page.getByRole('row').filter({hasText:'Fixture Ridge'});
    await fixture.getByRole('button',{name:'Edit',exact:true}).click();
    modal = page.getByRole('dialog');
    await modal.getByLabel('city').fill('Fixture Harbor');
    await modal.getByRole('button',{name:'Save row'}).click();
    await page.getByRole('cell',{name:'Fixture Harbor',exact:true}).waitFor();
    await page.reload();
    await picker.selectOption('oltp.GeoLocation');
    await page.getByRole('cell',{name:'Fixture Harbor',exact:true}).waitFor();
    await page.getByLabel('Sort column').selectOption('city');
    await page.getByLabel('Direction').selectOption('desc');
    await page.getByRole('button',{name:'Apply',exact:true}).click();
    await page.getByRole('cell',{name:'Fixture Harbor',exact:true}).waitFor();
    await screenshot('03-tables');
    await page.getByRole('row').filter({hasText:'Fixture Harbor'}).getByRole('button',{name:'Delete',exact:true}).click();
    await page.getByRole('button',{name:'Delete row',exact:true}).click();
    await page.getByText('Row deleted in SQL Server.').waitFor();
    assert.equal(await page.getByRole('cell',{name:'Fixture Harbor',exact:true}).count(),0);

    await navigation('SQL Workspace');
    await heading('SQL Workspace');
    await page.getByRole('button',{name:'Run query'}).click();
    await page.getByRole('cell',{name:'S006',exact:true}).waitFor();
    await screenshot('04-query');
    await page.getByLabel('Saved example').selectOption({label:'Net sales by category'});
    await page.getByRole('button',{name:'Run query'}).click();
    await page.getByRole('cell',{name:'195',exact:true}).waitFor();
    await page.getByRole('button',{name:'Manual SQL',exact:true}).click();
    await page.getByLabel('SQL statement').fill('SELECT sale_id, total_amount FROM oltp.Sales ORDER BY total_amount DESC');
    await page.getByRole('button',{name:'Run query'}).click();
    await page.getByText(/^6 rows · \d+ ms$/).waitFor();
    await page.getByLabel('SQL statement').fill('DELETE FROM oltp.Sales');
    await page.getByRole('button',{name:'Run query'}).click();
    await page.getByRole('alert').filter({hasText:'Only one SELECT statement can run here.'}).waitFor();

    await navigation('Tables');
    await picker.selectOption('oltp.Sales');
    await page.getByRole('button',{name:'Create row'}).click();
    modal = page.getByRole('dialog');
    for (const [field,value] of Object.entries({
      sale_id:'S-DEMO', user_id:'U001', sale_date:'2025-04-01', product_id:'P-STRAP',
      unit_price:'20.00', quantity:'2', region:'North', sales_rep_id:'R001',
    })) await modal.getByLabel(field,{exact:false}).fill(value);
    await modal.getByLabel('payment_method').selectOption('PayPal');
    await modal.getByLabel('sales_channel').selectOption('Online');
    await modal.getByRole('button',{name:'Save row'}).click();
    await page.getByRole('cell',{name:'S-DEMO',exact:true}).waitFor();
    await navigation('Analytics');
    await heading('Analytics');
    await page.getByLabel('Month',{exact:true}).fill('2025-04');
    await page.getByRole('button',{name:'Apply month'}).click();
    await page.getByText('No rows in this period.',{exact:true}).first().waitFor();

    await navigation('ETL');
    await heading('ETL');
    await page.getByRole('button',{name:'Refresh warehouse'}).click();
    await page.getByText(/Run \d+ succeeded. Net sales: 324.74/).waitFor();
    await page.getByRole('button',{name:'Refresh warehouse'}).click();
    await page.getByText(/Run \d+ succeeded. Net sales: 324.74/).waitFor();
    await page.getByRole('row').filter({hasText:'324.74'}).nth(1).waitFor();
    await screenshot('05-etl');

    await navigation('Analytics');
    await page.getByRole('table',{name:'Sales by month',exact:true}).getByRole('cell',{name:'40',exact:true}).waitFor();
    await page.getByRole('button',{name:'All months'}).click();
    await page.getByRole('img',{name:/Sales by month/}).waitFor();
    await screenshot('06-analytics');

    await page.setViewportSize({width:390,height:844});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
    await navigation('Tables');
    await picker.selectOption('oltp.GeoLocation');
    await page.getByRole('button',{name:'Create row'}).click();
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('dialog').count(),0);
    await page.getByRole('button',{name:'Sign out'}).click();
    await login('viewer',app.viewer);
    await heading('Tables');
    assert.equal(await page.getByRole('button',{name:'Create row'}).count(),0);
    await navigation('SQL Workspace');
    await page.getByRole('button',{name:'Manual SQL',exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Ask AI',exact:true}).count(),0);
    await navigation('ETL');
    await heading('ETL');
    assert.equal(await page.getByRole('button',{name:'Refresh warehouse'}).count(),0);
    const viewer = await request(app.origin,'login',{data:{username:'viewer',password:app.viewer}});
    assert.equal((await request(app.origin,'etl',{cookie:viewer.cookie,data:{}})).status,403);
    await page.getByRole('button',{name:'Sign out'}).click();
    await page.getByRole('button',{name:'Sign in'}).waitFor();
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
    try {
      admin = await connect('admin');
      await admin.request().query("DELETE FROM oltp.Sales WHERE sale_id='S-DEMO'");
      await admin.request().execute('etl.RefreshWarehouse');
    } finally {
      await admin?.close();
      await app.close();
    }
  }
});
