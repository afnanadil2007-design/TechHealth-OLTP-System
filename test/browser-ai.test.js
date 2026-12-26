import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { downloadModel } from '../app/ai/embed.js';
import { connect, target } from '../app/database.js';
import { draft, mockProvider, reply } from './ai-fixture.js';
import { serve } from './studio-fixture.js';

const ranking = `SELECT c.user_id, SUM(f.total_amount) AS net_sales
FROM dw.FactSales AS f
JOIN dw.DimCustomer AS c ON c.customer_key = f.customer_key
GROUP BY c.user_id
ORDER BY net_sales DESC`;

// Real Chrome, SQL Server, embedding model and vector index. Only the hosted model is scripted.
test('Ask AI workflow in Chrome',{ timeout:120000 },async () => {
  assert.match(target(),/^TechHealth_Test_/);
  const folder = await mkdtemp(join(tmpdir(),'techhealth-browser-ai-'));
  const previous = process.env.TH_AI_DIR;
  const evidence = process.env.TH_SCREENSHOTS ?? 'evidence';
  await mkdir(evidence,{ recursive:true });
  let answer;
  const { provider,sent } = mockProvider(message => answer(message));
  let app,browser,reader;
  try {
    process.env.TH_AI_DIR = folder;
    await downloadModel();
    app = await serve({ ai:{ provider } });
    reader = await connect('read');
    browser = await chromium.launch({ executablePath:process.env.TH_CHROME ?? '/usr/bin/google-chrome',headless:true });
    const page = await browser.newPage({ viewport:{ width:1440,height:960 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror',error => errors.push(error.message));
    const runs = [];
    page.on('request',request => { if (/\/api\/(query|ai\/run)$/.test(request.url())) runs.push(request.url()); });
    const press = name => page.getByRole('button',{ name,exact:true }).click();
    const button = name => page.getByRole('button',{ name,exact:true });
    const stage = text => page.locator('.ask-state').filter({ hasText:text }).waitFor();
    const editor = page.getByLabel('SQL statement');

    await page.goto(`${app.origin}/#query`);
    await page.getByLabel('Username').fill('operator');
    await page.getByLabel('Password').fill(app.operator);
    await press('Sign in');
    await press('Ask AI');
    await page.getByText('Schema index missing.').waitFor();
    assert.equal(await button('Generate SQL').isDisabled(),true);
    await press('Build schema index');
    await page.waitForFunction(() => !document.querySelector('.panel .primary').disabled,null,{ timeout:30000 });

    // Question, retrieval, generation and review, with nothing executed yet.
    let release;
    const held = new Promise(resolve => { release = resolve; });
    answer = async () => { await held; return reply(draft({ sql:ranking,explanation:'Ranks customers by net sales.' })); };
    await page.getByLabel('Question').fill('Which customers generated the highest net sales?');
    await press('Generate SQL');
    await stage('Generating');
    assert.equal(await page.locator('.ask-work').isVisible(),false);
    release();
    await stage('Ready for review.');
    assert.equal(await editor.inputValue(),ranking);
    await page.getByText('Ranks customers by net sales.').waitFor();
    await page.getByText(/^Schema context · \d+ objects/).click();
    await page.locator('.schema-context').getByText('dw.FactSales',{ exact:true }).waitFor();
    await page.getByText('dw.FactSales.customer_key = dw.DimCustomer.customer_key · FK_FactSales_Customer').waitFor();
    await page.getByText('Exact statement for SQL Server').click();
    await page.locator('pre').filter({ hasText:'SELECT TOP (101) [c].[user_id]' }).waitFor();
    assert.deepEqual(runs,[]);
    await page.screenshot({ path:`${evidence}/07-ask-ai-review.jpg`,quality:86,fullPage:true });

    // Refinement replaces the SQL and needs its own approval.
    const top = ranking.replace('SELECT ','SELECT TOP (2) ');
    answer = () => reply(draft({ sql:top,explanation:'Keeps the two highest.' }));
    await page.getByLabel('Change it in plain English').fill('Only show the top two customers.');
    await press('Refine SQL');
    await page.getByText('Keeps the two highest.').waitFor();
    assert.equal(await editor.inputValue(),top);
    assert.ok(sent.at(-1).body.messages[1].content.includes('PREVIOUS SQL'));
    assert.deepEqual(runs,[]);

    // A refused refinement keeps the SQL and shows its review again before it can be approved.
    answer = () => reply(draft({ outcome:'unsupported',explanation:'No such data.' }));
    await page.getByLabel('Change it in plain English').fill('Add the advertising cost of these sales');
    await press('Refine SQL');
    await stage('Not supported.');
    await page.getByText('Reads dw.DimCustomer, dw.FactSales').waitFor();
    assert.equal(await editor.inputValue(),top);

    // A direct edit withdraws approval at once, then the server checks the new text.
    const edited = top.replace('AS net_sales','AS net_sales, COUNT(*) AS purchases');
    await editor.fill(edited);
    assert.equal(await button('Approve and run').isDisabled(),true);
    await stage('Ready for review. Your edited SQL is valid and has not run.');
    await page.getByText(/^Returns user_id varchar\(10\), net_sales decimal\(38,2\), purchases int$/).waitFor();
    await press('Approve and run');
    await stage('Results.');
    const expected = (await reader.request().query(`SELECT TOP (2) user_id,SUM(total_amount) AS net,COUNT(*) AS n
      FROM oltp.Sales GROUP BY user_id ORDER BY net DESC`)).recordset;
    const shown = await page.getByRole('table',{ name:'Query results' }).locator('tbody tr').evaluateAll(rows =>
      rows.map(row => [...row.cells].map(cell => cell.textContent)));
    assert.deepEqual(shown,expected.map(row => [row.user_id,String(row.net),String(row.n)]));
    assert.deepEqual(shown,[['U001','144.74','3'],['U002','95','2']]);
    assert.equal(runs.length,1);
    await page.screenshot({ path:`${evidence}/08-ask-ai-results.jpg`,quality:86,fullPage:true });

    // Unsafe text cannot be approved.
    await editor.fill('DELETE FROM oltp.Sales');
    await stage('Only one SELECT statement can run here.');
    assert.equal(await button('Approve and run').isDisabled(),true);
    assert.equal(await page.getByRole('table',{ name:'Query results' }).count(),0);

    // Work survives navigation, and each non-query outcome is distinct.
    await page.getByRole('link',{ name:'Overview',exact:true }).click();
    await page.getByRole('heading',{ name:'Overview',exact:true }).waitFor();
    await page.getByRole('link',{ name:'SQL Workspace',exact:true }).click();
    assert.equal(await editor.inputValue(),'DELETE FROM oltp.Sales');
    answer = () => reply(draft({ outcome:'clarify',explanation:'',clarification:'Which measure?' }));
    await page.getByLabel('Question').fill('Which coach is the best?');
    await press('Generate SQL');
    await stage('One detail is needed. Which measure?');
    answer = () => reply(draft({ outcome:'unsupported',explanation:'The schema has no advertising data.' }));
    await page.getByLabel('Question').fill('Sales from advertising campaigns');
    await press('Generate SQL');
    await stage('Not supported.');
    await page.getByText('The schema has no advertising data.').waitFor();
    answer = () => new Response('{}',{ status:429,headers:{ 'retry-after':'9' } });
    await press('Generate SQL');
    await stage('Try again in 9 seconds.');
    answer = message => new Promise((_,reject) => message.signal.addEventListener('abort',() => reject(message.signal.reason)));
    await press('Generate SQL');
    await stage('Generating');
    await press('Cancel');
    await stage('Cancelled.');
    assert.equal(runs.length,1);

    // The other modes do not depend on the provider, and the layout holds on a laptop and a phone.
    await press('Saved examples');
    await press('Run query');
    await page.getByRole('cell',{ name:'S006',exact:true }).waitFor();
    await press('Ask AI');
    for (const [width,height] of [[1920,1080],[1366,768],[390,844]]) {
      await page.setViewportSize({ width,height });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true,`${width}px`);
    }
    assert.deepEqual(errors,[]);
  } finally {
    await browser?.close();
    await reader?.close();
    await app?.close();
    if (previous === undefined) delete process.env.TH_AI_DIR; else process.env.TH_AI_DIR = previous;
    await rm(folder,{ recursive:true,force:true });
  }
});
