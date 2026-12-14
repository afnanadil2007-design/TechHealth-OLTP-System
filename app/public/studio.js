const by = selector => document.querySelector(selector);
const view = by('#view');
const dialog = by('#dialog');
const status = by('#status');
const values = { role:null, metadata:null, table:'oltp.Customers', focus:'oltp.Sales', schema:'all',
  search:'', offset:0, prefix:'', sort:'', direction:'asc', sql:'', month:'', route:0 };
const labels = { overview:'Overview', schema:'Schema Explorer', tables:'Tables',
  query:'SQL Workspace', etl:'ETL', analytics:'Analytics' };
const fmt = new Intl.NumberFormat('en',{maximumFractionDigits:2});
const metric = new Intl.NumberFormat('en',{minimumFractionDigits:2,maximumFractionDigits:2});

function node(tag, text = '', attributes = {}) {
  const result = document.createElement(tag);
  if (text !== '') result.textContent = text;
  for (const [key,value] of Object.entries(attributes)) result.setAttribute(key,value);
  return result;
}

function group(className,...children) {
  const result = node('div','',{class:className});
  result.append(...children);
  return result;
}

function button(text, action, className = '') {
  const result = node('button',text,{type:'button',class:className});
  result.addEventListener('click',action);
  return result;
}

let nextField = 0;
function label(text,input) {
  const id = `field-${++nextField}`;
  const caption = node('span',text,{id:`${id}-label`});
  const field = node('label','',{for:id});
  input.id = id;
  input.setAttribute('aria-labelledby',caption.id);
  field.append(caption,input);
  return field;
}

function select(options,current) {
  const field = node('select');
  for (const [value,text] of options) field.append(node('option',text,{value}));
  field.value = current;
  return field;
}

function heading(title,text) {
  return group('intro',node('h1',title,{tabindex:'-1'}),node('p',text,{class:'muted'}));
}

function message(text,error = false) {
  status.textContent = text;
  status.dataset.error = String(error);
}

class ApiError extends Error {
  constructor(message,status) {
    super(message);
    this.status = status;
  }
}

async function api(path,data,signal) {
  const options = data === undefined ? {signal} :
    { method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal };
  const response = await fetch(`/api/${path}`,options);
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401 && values.role && path !== 'login') session(null);
    throw new ApiError(result.error,response.status);
  }
  return result;
}

function format(value,dateOnly = false) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  const text = String(value);
  if (/^\d{4}-\d\d-\d\dT/.test(text)) {
    if (dateOnly || text.endsWith('T00:00:00.000Z')) return text.slice(0,10);
    return `${text.slice(0,19).replace('T',' ')} UTC`;
  }
  return text;
}

function dataGrid(columns,data,description,actions) {
  if (!data.length) return node('p','No matching rows.',{class:'muted'});
  const table = node('table','',{class:'data-table'});
  const header = node('thead');
  const cells = node('tr');
  for (const col of columns) cells.append(node('th',col,{scope:'col'}));
  if (actions) cells.append(node('th','Actions',{scope:'col'}));
  header.append(cells);
  const body = node('tbody');
  for (const row of data) {
    const cells = node('tr');
    for (const col of columns) cells.append(node('td',format(row[col])));
    if (actions) {
      const cell = node('td');
      cell.append(actions(row));
      cells.append(cell);
    }
    body.append(cells);
  }
  table.append(header,body);
  table.setAttribute('aria-label',description);
  const wrap = group('table-wrap',table);
  wrap.tabIndex = 0;
  wrap.setAttribute('role','region');
  wrap.setAttribute('aria-label',description);
  return wrap;
}

async function metadata() {
  return values.metadata ??= await api('schema');
}

function connection(data) {
  const info = by('#connection');
  info.textContent = `Connected · ${data.counts.database_name} · Synthetic data · Last load ${data.last ? format(data.last.ended_utc) : 'pending'}`;
}

async function updateConnection() {
  try {
    const result = await api('overview');
    if (values.role) connection(result);
    return result;
  } catch (error) {
    by('#connection').textContent = 'Database unavailable · Synthetic data';
    throw error;
  }
}

async function overview() {
  const data = await updateConnection();
  const { counts,last } = data;
  const metrics = group('metrics',...[
    ['Customers',counts.customers],['Products',counts.products],['Operational sale rows',counts.sales],
    ['Warehouse tables',counts.warehouse_tables],
  ].map(([title,count]) => group('metric',node('strong',fmt.format(count)),node('span',title))));
  const flow = group('panel stack',node('h2','Data flow'),group('flow',
    node('a','oltp · Operational data',{href:'#tables'}),node('span','→',{'aria-hidden':'true'}),
    node('a','etl · Refresh',{href:'#etl'}),node('span','→',{'aria-hidden':'true'}),
    node('a','dw · Warehouse',{href:'#schema'}),node('span','→',{'aria-hidden':'true'}),
    node('a','Analytics',{href:'#analytics'})),
    node('p','Operational changes appear in analytics after a successful warehouse refresh.',{class:'muted'}));
  const quality = last ? group('panel stack',node('h2','Last reconciled load'),
    node('p',`Run ${last.run_id} matched source counts across five facts and reconciled net sales to ${metric.format(last.sales_total)} demo currency.`),
    node('p',`${last.sales_rows} sales · ${last.metric_rows} customer-months · ${last.device_rows} devices · ${last.ticket_rows} tickets · ${last.assignment_rows} assignments`,{class:'muted'})) :
    group('panel stack',node('h2','Warehouse awaiting its first load'),node('p','Open ETL to make the first snapshot.'));
  return [heading('Overview','Operational records and analytical snapshots in one SQL Server database.'),metrics,group('stack',flow,quality)];
}

function svg(tag,attrs = {},text = '') {
  const element = document.createElementNS('http://www.w3.org/2000/svg',tag);
  for (const [key,value] of Object.entries(attrs)) element.setAttribute(key,value);
  if (text) element.textContent = text;
  return element;
}

function focusedGraph(table,edges) {
  const left = [...new Set(edges.filter(edge => edge.parent === table.name).map(edge => edge.child))];
  const right = [...new Set(edges.filter(edge => edge.child === table.name).map(edge => edge.parent))];
  const height = Math.max(108,38 * Math.max(left.length,right.length) + 24);
  const diagram = svg('svg',{viewBox:`0 0 780 ${height}`,role:'img','aria-label':`Physical foreign keys for ${table.name}. Details are listed below.`});
  const center = height / 2;
  for (const [side,names] of [[0,left],[1,right]]) {
    for (const [index,name] of names.entries()) {
      const y = center + (index - (names.length - 1) / 2) * 38;
      const x = side ? 527 : 10;
      diagram.append(svg('line',{x1:side ? 511 : 253,y1:side ? center : y,x2:side ? 527 : 268,y2:side ? y : center}));
      diagram.append(svg('rect',{x,y:y-14,width:243,height:28,rx:4}),svg('text',{x:x+121,y:y+4,'text-anchor':'middle'},name));
    }
  }
  diagram.append(svg('rect',{x:268,y:center-17,width:243,height:34,rx:5,class:'focus-node'}),
    svg('text',{x:389,y:center+4,'text-anchor':'middle'},table.name));
  return group('graph',diagram);
}

function goTable(name) {
  if (name !== values.table) Object.assign(values,{table:name,offset:0,prefix:'',sort:'',direction:'asc'});
  location.hash = 'tables';
}

async function schema() {
  const model = await metadata();
  const filter = select([['all','All schemas'],['oltp','oltp · Operational'],['dw','dw · Warehouse'],['etl','etl · Load state']],values.schema);
  const search = node('input','',{type:'search',placeholder:'Table or view'});
  search.value = values.search;
  const list = group('list');
  const detail = group('panel stack');
  function draw() {
    const matches = model.tables.filter(table =>
      (values.schema === 'all' || table.name.startsWith(`${values.schema}.`)) &&
      table.name.toLowerCase().includes(values.search.toLowerCase()));
    const table = matches.find(t => t.name === values.focus) ?? matches[0];
    list.replaceChildren(...matches.map(t => {
      const control = button(t.name,() => { values.focus = t.name; draw(); list.querySelector('[aria-pressed="true"]')?.focus(); });
      control.setAttribute('aria-pressed',String(t === table));
      return control;
    }));
    if (!table) {
      detail.replaceChildren(node('p','No schema objects match the filter.'));
      return;
    }
    const edges = model.relationships.filter(edge => edge.child === table.name || edge.parent === table.name);
    const relationList = node('ul','',{class:'relations'});
    for (const edge of edges) {
      const other = edge.parent === table.name ? edge.child : edge.parent;
      const li = node('li',`${edge.child} (${edge.pairs.map(c => c.child).join(', ')}) references ${edge.parent} (${edge.pairs.map(c => c.parent).join(', ')}) `);
      if (!edge.trusted) li.append(node('span',' · Untrusted or disabled '));
      li.append(button(`Inspect ${other}`,() => { values.focus = other; values.search = ''; search.value = ''; draw(); detail.querySelector('h2').focus(); }));
      relationList.append(li);
    }
    detail.replaceChildren(node('h2',table.name,{tabindex:'-1'}),
      group('toolbar',node('p',`${table.kind} · ${table.kind === 'View' ? 'Sort key' : 'Primary key'}: ${table.key.join(', ')}`,{class:'muted'}),
        button('Browse rows',() => goTable(table.name))),
      focusedGraph(table,edges),node('h3','Physical foreign keys'),
      edges.length ? relationList : node('p','No physical foreign keys for this object.',{class:'muted'}),
      node('h3','Columns'),
      dataGrid(['Column','Type','Nullable','Key'],table.columns.map(c => ({
        Column:c.name, Type:columnType(c), Nullable:c.is_nullable ? 'Yes' : 'No',
        Key:c.pk_order ? `PK ${c.pk_order}` : '',
      })),'SQL Server column metadata'));
  }
  filter.addEventListener('change',() => { values.schema = filter.value; draw(); });
  search.addEventListener('input',() => { values.search = search.value; draw(); });
  draw();
  return [heading('Schema Explorer','Inspect SQL Server catalog objects and the foreign keys around each selection.'),
    group('split',group('panel stack',label('Schema',filter),label('Search objects',search),list),detail)];
}

function columnType(col) {
  if (['varchar','char'].includes(col.type)) return `${col.type}(${col.max_length})`;
  if (col.type === 'decimal') return `decimal(${col.precision},${col.scale})`;
  return col.type;
}

const choices = {
  gender:['F','M'], subscription_type:['Basic','Premium','Enterprise'],
  device_status:['Active','Inactive','Retired'], ticket_status:['Open','In Progress','Resolved'],
  payment_method:['Bank Transfer','Credit Card','PayPal'], sales_channel:['Direct Sales','Retail','Online'],
};

function keyFor(table,row) {
  return Object.fromEntries(table.key.map(key => [key,row[key]]));
}

async function editDialog(table,action,row) {
  const prior = document.activeElement;
  const model = await metadata();
  const form = node('form');
  const submit = node('button',action === 'delete' ? 'Delete row' : 'Save row',
    {type:'submit',class:action === 'delete' ? 'danger' : 'primary'});
  const cancel = button('Cancel',() => dialog.close());
  const error = node('p','',{id:'dialog-error',role:'alert'});
  const fields = group('fields');
  const inputs = new Map();
  const title = node('h2',`${action === 'create' ? 'Create' : action === 'update' ? 'Edit' : 'Delete'} ${table.name}`,
    {id:'dialog-title'});
  if (action !== 'delete') {
    for (const col of table.columns) {
      if (col.is_identity || col.is_computed || (action === 'update' && (col.pk_order ||
          (table.name === 'oltp.Products' && col.name === 'product_id')))) continue;
      let input;
      if (col.type === 'bit') input = select([['','Use default'],['true','Yes'],['false','No']],row ? String(row[col.name]) : '');
      else if (Object.hasOwn(choices,col.name)) input = select([['','Choose…'],...choices[col.name].map(x => [x,x])],row?.[col.name] ?? '');
      else {
        input = node('input','',{type:col.type === 'date' ? 'date' : 'text',name:col.name});
        if (['varchar','char'].includes(col.type)) input.maxLength = col.max_length;
        if (['int','bigint','decimal'].includes(col.type)) input.inputMode = col.type === 'decimal' ? 'decimal' : 'numeric';
        input.value = row?.[col.name] == null ? '' : col.type === 'date' ? row[col.name].slice(0,10) : String(row[col.name]);
      }
      input.name = col.name;
      input.required = !col.is_nullable && (action !== 'create' || !col.has_default);
      inputs.set(col.name,{col,input,original:input.value});
      const field = label(col.name,input);
      field.append(node('small',`${columnType(col)} · ${col.is_nullable ? 'Optional' : col.has_default && action === 'create' ? 'Default available' : 'Required'}`));
      fields.append(field);
      const edge = model.relationships.find(e => e.child === table.name && e.pairs[0].child === col.name);
      if (edge && input instanceof HTMLInputElement) {
        const id = `fk-${col.name}`;
        input.setAttribute('list',id);
        const options = node('datalist','',{id});
        fields.append(options);
        api(`table?${new URLSearchParams({name:edge.parent})}`).then(data => {
          for (const parentRow of data.rows) options.append(node('option','',{value:parentRow[edge.pairs[0].parent]}));
        }).catch(() => {});
      }
    }
  }
  const summary = action === 'delete' ? node('p',`Delete ${table.key.map(k => `${k}=${format(row[k])}`).join(', ')}?`) : fields;
  form.append(title,summary,error,group('toolbar',cancel,submit));
  form.addEventListener('submit',async event => {
    event.preventDefault();
    submit.disabled = cancel.disabled = true;
    error.textContent = '';
    const data = {};
    if (action !== 'create') data.key = keyFor(table,row);
    if (action !== 'delete') {
      data.values = {};
      for (const [name,{col,input,original}] of inputs) {
        if (action === 'update' && input.value === original) continue;
        if (action === 'create' && input.value === '' && (col.has_default || col.is_nullable)) continue;
        data.values[name] = input.value === '' && col.is_nullable ? null : col.type === 'bit' ? input.value === 'true' : input.value;
      }
    }
    try {
      await api(`table?${new URLSearchParams({name:table.name,action})}`,data);
      dialog.close();
      await render(`Row ${{create:'created',update:'updated',delete:'deleted'}[action]} in SQL Server.`);
      view.querySelector('h1')?.focus();
    } catch (ex) {
      error.textContent = ex.message;
    } finally {
      submit.disabled = cancel.disabled = false;
    }
  });
  dialog.oncancel = event => { if (submit.disabled) event.preventDefault(); };
  dialog.addEventListener('close',() => { if (prior.isConnected) prior.focus(); },{once:true});
  dialog.replaceChildren(form);
  dialog.showModal();
}

async function tables() {
  const model = await metadata();
  const table = model.tables.find(t => t.name === values.table) ?? model.tables[0];
  const object = select(model.tables.map(t => [t.name,t.name]),table.name);
  const filter = node('input','',{type:'search',maxlength:'64',placeholder:'Prefix'});
  filter.value = values.prefix;
  const sort = select(table.columns.map(c => [c.name,c.name]),values.sort || table.key[0]);
  const direction = select([['asc','Ascending'],['desc','Descending']],values.direction);
  const controls = node('form','',{class:'toolbar'});
  const mayCreate = values.role === 'operator' && table.capability !== 'read';
  const mayEdit = values.role === 'operator' && table.capability === 'crud';
  const out = group('stack');
  let pageRequest = 0;
  async function load(reselect) {
    const attempt = ++pageRequest;
    const route = values.route;
    const params = new URLSearchParams({name:table.name,offset:values.offset,prefix:values.prefix,
      sort:values.sort || table.key[0],direction:values.direction});
    out.replaceChildren(node('p','Loading rows…',{role:'status',class:'muted'}));
    try {
      const data = await api(`table?${params}`);
      if (attempt !== pageRequest || route !== values.route) return;
      const columns = table.columns.map(c => c.name);
      const actions = mayEdit ? row => group('row-actions',button('Edit',() => editDialog(table,'update',row)),
        button('Delete',() => editDialog(table,'delete',row),'danger')) : undefined;
      const prev = button('Previous page',() => { values.offset -= 25; load('prev'); });
      const next = button('Next page',() => { values.offset += 25; load('next'); });
      prev.disabled = values.offset === 0;
      next.disabled = !data.more;
      out.replaceChildren(dataGrid(columns,data.rows,table.name,actions),group('toolbar',prev,next,
        node('span',data.rows.length ? `Rows ${values.offset + 1}–${values.offset + data.rows.length}` : 'No rows',{class:'muted'})));
      if (reselect) (reselect === 'prev' ? prev : next).focus();
    } catch (error) {
      if (attempt === pageRequest && route === values.route) out.replaceChildren(node('p',error.message,{role:'alert'}));
    }
  }
  object.addEventListener('change',() => { goTable(object.value); render(); });
  controls.addEventListener('submit',event => {
    event.preventDefault();
    Object.assign(values,{offset:0,prefix:filter.value,sort:sort.value,direction:direction.value});
    load();
  });
  controls.append(label(`Filter ${table.key[0]}`,filter),label('Sort column',sort),label('Direction',direction),
    node('button','Apply',{type:'submit'}));
  if (mayCreate) controls.append(button('Create row',() => editDialog(table,'create'),'primary'));
  const detail = table.capability === 'append' ? 'Financial rows are append-only in Studio.' :
    mayEdit ? 'Create, edit and delete eligible operational rows.' : 'Read-only access.';
  load();
  return [heading('Tables',detail),
    group('panel stack',group('toolbar',label('Table or view',object)),controls,out)];
}

async function sqlWorkspace() {
  const samples = await api('examples');
  const selection = select([['','Custom SELECT'],...samples.map((e,i) => [String(i),e.label])],'');
  const editor = node('textarea','',{spellcheck:'false',maxlength:'1600'});
  editor.value = values.sql || samples[0].text;
  selection.value = String(samples.findIndex(sample => sample.text === editor.value));
  if (selection.selectedIndex < 0) selection.value = '';
  selection.addEventListener('change',() => {
    if (selection.value !== '') editor.value = samples[Number(selection.value)].text;
    values.sql = editor.value;
  });
  editor.addEventListener('input',() => {
    const index = samples.findIndex(sample => sample.text === editor.value.trim());
    selection.value = index < 0 ? '' : String(index);
    values.sql = editor.value;
  });
  const output = group('stack');
  let current;
  const cancel = button('Cancel query',() => current?.abort());
  cancel.disabled = true;
  const run = button('Run query',async () => {
    current = new AbortController();
    run.disabled = true;
    cancel.disabled = false;
    output.replaceChildren(node('p','Running query…',{role:'status'}));
    try {
      const data = await api('query',{text:editor.value},current.signal);
      output.replaceChildren(node('p',`${data.rows.length} rows · ${data.durationMs} ms${data.truncated ? ' · truncated at 100 rows' : ''}`,
        {role:'status',class:'muted'}),dataGrid(data.columns,data.rows,'Query results'));
    } catch (error) {
      output.replaceChildren(node('p',error.name === 'AbortError' ? 'Query cancelled.' : error.message,{role:'alert'}));
    } finally {
      run.disabled = false;
      cancel.disabled = true;
    }
  },'primary');
  return [heading('SQL Workspace','Run vetted examples or a single SELECT against the local demo.'),
    group('panel stack',group('toolbar',label('Saved examples',selection)),label('SQL statement',editor),
      node('p','Custom SELECTs support one named table or view, a column list or *, and optional ORDER BY. Results are capped at 100 rows.',{class:'muted'}),
      group('toolbar',run,cancel),output)];
}

function duration(run) {
  return run.ended_utc ? `${new Date(run.ended_utc) - new Date(run.started_utc)} ms` : 'Pending';
}

async function etl() {
  const panel = group('panel stack');
  const start = button('Refresh warehouse',refresh,'primary');
  let loading = false;
  const route = values.route;
  async function load() {
    const { active,runs } = await api('etl');
    if (route !== values.route) return;
    start.disabled = active || loading;
    const controls = group('toolbar');
    if (values.role === 'operator') controls.append(start);
    controls.append(button('Reload history',() => load().catch(error => message(error.message,true))));
    const history = dataGrid(
      ['Run','Status','Started','Ended','Duration','Dimensions','Sales','Metrics','Devices','Tickets','Assignments','Net sales','Error'],
      runs.map(run => ({
        Run:run.run_id,Status:run.status,Started:run.started_utc,Ended:run.ended_utc,Duration:duration(run),
        Dimensions:run.dimension_rows,Sales:run.sales_rows,Metrics:run.metric_rows,Devices:run.device_rows,
        Tickets:run.ticket_rows,Assignments:run.assignment_rows, 'Net sales':run.sales_total,
        Error:run.error_number ? `${run.error_number}: ${run.error_summary}` : '',
      })),'Warehouse load history');
    history.classList.add('etl-history');
    panel.replaceChildren(controls,active ? node('p','Refresh in progress…',{role:'status'}) : node('p',
      'A successful refresh replaces the warehouse snapshot and reconciles source totals.',{class:'muted'}),history);
  }
  async function refresh() {
    loading = start.disabled = true;
    message('Requesting warehouse refresh…');
    const timer = setInterval(() => {
      if (route === values.route) load().catch(() => {});
    },1000);
    try {
      const { run } = await api('etl',{});
      if (route === values.route) message(`Run ${run.run_id} succeeded. Net sales: ${metric.format(run.sales_total)} demo currency.`);
      updateConnection().catch(() => {});
    } catch (error) {
      if (route === values.route) message(error.message,true);
    } finally {
      clearInterval(timer);
      loading = false;
      if (route === values.route) load().catch(error => message(error.message,true));
    }
  }
  await load();
  return [heading('ETL','Refresh and inspect the recorded warehouse loads.'),panel];
}

const chartFields = {
  sales:['net_sales',null],categories:['net_sales','product_category'],
  tickets:['tickets','ticket_status'],activity:['avg_daily_steps',null],
};
function chart(set) {
  const [field,series] = chartFields[set.id];
  const recent = set.rows.slice(-7);
  const max = Math.max(...recent.map(row => Number(row[field])),1);
  const drawing = svg('svg',{viewBox:`0 0 460 ${20 + 29 * recent.length}`,class:'chart',role:'img',
    'aria-label':`${set.title}. ${set.units}. Exact values are listed in the table below.`});
  recent.forEach((row,i) => {
    const y = 8 + i * 29;
    const month = row.month_start.slice(0,7);
    drawing.append(svg('text',{x:1,y:y+13},series ? `${month}  ${row[series]}` : month),
      svg('rect',{x:155,y,width:210 * Number(row[field]) / max,height:16,rx:2}),
      svg('text',{x:373,y:y+13},set.id === 'sales' || set.id === 'categories' ? metric.format(row[field]) : fmt.format(row[field])));
  });
  return drawing;
}

async function analytics() {
  const periods = node('input','',{type:'month',min:'2000-01',max:'2099-12'});
  periods.value = values.month;
  const form = node('form','',{class:'toolbar'});
  const clear = button('All months',() => { values.month = ''; render(); });
  form.append(label('Month',periods),node('button','Apply month',{type:'submit'}),clear);
  form.addEventListener('submit',event => { event.preventDefault(); values.month = periods.value; render(); });
  const data = await api(`analytics?${new URLSearchParams({month:values.month})}`);
  const cards = data.map(set => {
    const card = group('panel stack',node('h2',set.title),node('p',set.units,{class:'muted'}));
    if (set.rows.length) card.append(chart(set),dataGrid(Object.keys(set.rows[0]),set.rows,set.title));
    else card.append(node('p','No rows in this period.',{class:'muted'}));
    if (set.more) card.append(node('p','Showing the first 100 results.',{class:'muted'}));
    return card;
  });
  return [heading('Analytics','Results use the last loaded warehouse snapshot.'),
    group('stack',form,group('analytics-grid',...cards))];
}

const screens = {overview,schema,tables,query:sqlWorkspace,etl,analytics};

async function render(confirmation = '') {
  if (!values.role) return;
  const id = ++values.route;
  const hash = location.hash.slice(1);
  const page = Object.hasOwn(screens,hash) ? hash : 'overview';
  for (const link of document.querySelectorAll('nav a')) {
    if (link.hash === `#${page}`) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
  document.title = `${labels[page]} · TechHealth Data Studio`;
  message(confirmation);
  view.replaceChildren(node('p',`Loading ${labels[page]}…`,{class:'muted',role:'status'}));
  try {
    const result = await screens[page]();
    if (id === values.route) view.replaceChildren(...result);
  } catch (error) {
    if (id === values.route) {
      view.replaceChildren(heading(labels[page],'The workspace could not load.'),
        button('Retry',() => render(),'primary'));
      message(error.message,true);
    }
  }
}

function session(role) {
  values.role = role;
  values.metadata = null;
  values.route++;
  by('#shell').hidden = !role;
  by('#login').hidden = Boolean(role);
  by('#role').textContent = role ?? '';
  if (role) {
    if (location.hash && location.hash !== '#overview') updateConnection().catch(() => {});
    render();
  } else {
    if (dialog.open) dialog.close();
    view.replaceChildren();
    by('#sign-in').elements.password.value = '';
    by('#sign-in').elements.username.focus();
  }
}

by('#sign-in').addEventListener('submit',async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('button');
  submit.disabled = true;
  by('#login-status').textContent = '';
  try {
    const data = await api('login',Object.fromEntries(new FormData(form)));
    form.elements.password.value = '';
    session(data.role);
  } catch (error) {
    by('#login-status').textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
by('#sign-out').addEventListener('click',async () => {
  try { await api('logout',{}); session(null); }
  catch (error) { if (values.role) message(error.message,true); }
});
window.addEventListener('hashchange',() => {
  if (location.hash !== '#main') {
    render();
    by('#main').focus();
  }
});
api('session').then(data => session(data.role)).catch(error => {
  session(null);
  by('#login-status').textContent = error.message;
});
