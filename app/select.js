import { businessLinks, Problem } from './catalog.js';
import { ident } from './database.js';

// A closed T-SQL SELECT grammar. Text is parsed, every name is resolved against the allowlisted catalog and a
// new statement is written from the syntax tree. The author's text itself is never sent to SQL Server.
export const rowLimit = 101; // One more than the rows shown, so truncation is detectable.
export const maxText = 4000;
const maxDepth = 24;

const reserved = new Set(`ADD ALL ALTER AND ANY AS ASC AUTHORIZATION BACKUP BEGIN BETWEEN BREAK BROWSE BULK BY CASCADE CASE
CHECK CHECKPOINT CLOSE CLUSTERED COLLATE COLUMN COMMIT COMPUTE CONSTRAINT CONTAINS CONTAINSTABLE CONTINUE CONVERT CREATE CROSS
CURRENT CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP CURRENT_USER CURSOR DATABASE DBCC DEALLOCATE DECLARE DEFAULT DELETE DENY DESC
DISK DISTINCT DISTRIBUTED DOUBLE DROP DUMP ELSE END ERRLVL ESCAPE EXCEPT EXEC EXECUTE EXISTS EXIT EXTERNAL FETCH FILE FILLFACTOR
FOR FOREIGN FREETEXT FREETEXTTABLE FROM FULL FUNCTION GO GOTO GRANT GROUP HAVING HOLDLOCK IDENTITY IDENTITYCOL IDENTITY_INSERT IF
IN INDEX INNER INSERT INTERSECT INTO IS JOIN KEY KILL LEFT LIKE LINENO LOAD MERGE NATIONAL NOCHECK NONCLUSTERED NOT NULL NULLIF OF
OFF OFFSET OFFSETS ON OPEN OPENDATASOURCE OPENQUERY OPENROWSET OPENXML OPTION OR ORDER OUTER OVER PERCENT PIVOT PLAN PRECISION
PRIMARY PRINT PROC PROCEDURE PUBLIC RAISERROR READ READTEXT RECONFIGURE REFERENCES REPLICATION RESTORE RESTRICT RETURN REVERT
REVOKE RIGHT ROLLBACK ROWCOUNT ROWGUIDCOL RULE SAVE SCHEMA SECURITYAUDIT SELECT SESSION_USER SET SETUSER SHUTDOWN SOME STATISTICS
SYSTEM_USER TABLE TABLESAMPLE TEXTSIZE THEN TO TOP TRAN TRANSACTION TRIGGER TRUNCATE TRY_CONVERT TSEQUAL UNION UNIQUE UNPIVOT
UPDATE UPDATETEXT USE USER VALUES VARYING VIEW WAITFOR WHEN WHERE WHILE WITH WITHIN WRITETEXT`.split(/\s+/));

const aggregates = new Set(['COUNT','COUNT_BIG','SUM','AVG','MIN','MAX']);
const rankings = { ROW_NUMBER:[0,0], RANK:[0,0], DENSE_RANK:[0,0], LAG:[1,3], LEAD:[1,3] };
const scalars = { YEAR:[1,1], MONTH:[1,1], DAY:[1,1], EOMONTH:[1,2], DATEFROMPARTS:[3,3], ROUND:[2,3], ABS:[1,1],
  CEILING:[1,1], FLOOR:[1,1], COALESCE:[2,8], NULLIF:[2,2], ISNULL:[2,2], UPPER:[1,1], LOWER:[1,1], TRIM:[1,1],
  LEN:[1,1], LEFT:[2,2], RIGHT:[2,2], SUBSTRING:[3,3], CONCAT:[2,8] };
const dated = { DATEPART:1, DATENAME:1, DATETRUNC:1, DATEDIFF:2, DATEADD:2 };
const dateparts = new Set(['YEAR','QUARTER','MONTH','WEEK','DAY','DAYOFYEAR','WEEKDAY']);
export const supportedFunctions = [...aggregates,...Object.keys(rankings),...Object.keys(scalars),...Object.keys(dated),'CAST','CONVERT'];

const fail = message => { throw new Problem(400,message); };

function tokenize(text) {
  const tokens = [];
  const pattern = /([ \t\r\n]+)|([A-Za-z_][A-Za-z0-9_]*)|\[([A-Za-z_][A-Za-z0-9_ ]{0,126})\]|(\d{1,18}(?:\.\d{1,10})?)(?![A-Za-z0-9_.])|(<>|!=|<=|>=|[-+*/%=<>(),.;])/y;
  let at = 0;
  while (at < text.length) {
    if (text.startsWith('--',at) || text.startsWith('/*',at)) fail('Remove comments from the statement.');
    if (text[at] === "'" || /^[Nn]'/.test(text.slice(at,at + 2))) {
      let end = at + (text[at] === "'" ? 1 : 2);
      let value = '';
      for (;; end++) {
        if (end >= text.length) fail('Close the text literal with a single quote.');
        if (text[end] !== "'") value += text[end];
        else if (text[end + 1] === "'") { value += "'"; end++; }
        else break;
      }
      if (value.length > 400 || /[\u0000-\u001f\u007f]/.test(value)) fail('Use text literals of up to 400 printable characters.');
      tokens.push({ kind:'text',value });
      at = end + 1;
      continue;
    }
    pattern.lastIndex = at;
    const match = pattern.exec(text);
    if (!match) fail(`"${text.slice(at,at + 12).replace(/[^ -~]/g,'?')}" is not supported SQL here.`);
    const [all,space,word,bracketed,number,symbol] = match;
    if (word) tokens.push({ kind:'word',value:word,upper:word.toUpperCase() });
    else if (bracketed) tokens.push({ kind:'word',value:bracketed,upper:'',quoted:true });
    else if (number) tokens.push({ kind:'number',value:number });
    else if (symbol) tokens.push({ kind:'symbol',value:symbol });
    else if (!space) fail('Unsupported SQL text.');
    at += all.length;
  }
  return tokens;
}

function parse(tokens) {
  let at = 0;
  let depth = 0;
  const peek = (ahead = 0) => tokens[at + ahead];
  const isWord = (word,ahead = 0) => peek(ahead)?.upper === word;
  const isSymbol = (symbol,ahead = 0) => peek(ahead)?.kind === 'symbol' && peek(ahead).value === symbol;
  const word = value => isWord(value) && Boolean(++at);
  const symbol = value => isSymbol(value) && Boolean(++at);
  const shown = () => peek() ? `"${peek().value.slice(0,40)}"` : 'the end of the statement';
  const need = (ok,expected) => ok || fail(`Expected ${expected} before ${shown()}.`);
  const nested = work => {
    if (++depth > maxDepth) fail('The expression is nested too deeply.');
    const result = work();
    depth--;
    return result;
  };
  const name = what => {
    const token = peek();
    if (token?.kind !== 'word' || reserved.has(token.upper)) fail(`Expected ${what} before ${shown()}.`);
    at++;
    return token.value;
  };
  const list = item => {
    const items = [item()];
    while (symbol(',')) items.push(item());
    return items;
  };
  const integer = what => {
    const token = peek();
    if (token?.kind !== 'number' || !/^\d{1,9}$/.test(token.value)) fail(`Use a whole number for ${what}.`);
    at++;
    return Number(token.value);
  };
  const scalar = node => node.bool ? fail('A condition was used where a value is needed.') : node;
  const condition = node => node.bool ? node : fail('A value was used where a condition is needed.');
  const value = () => scalar(either());

  function either() {
    return nested(() => {
      let node = both();
      while (word('OR')) node = { type:'binary',op:'OR',left:condition(node),right:condition(both()),bool:true };
      return node;
    });
  }
  function both() {
    let node = negated();
    while (word('AND')) node = { type:'binary',op:'AND',left:condition(node),right:condition(negated()),bool:true };
    return node;
  }
  function negated() {
    return word('NOT') ? nested(() => ({ type:'not',value:condition(negated()),bool:true })) : predicate();
  }
  function predicate() {
    const left = sum();
    const comparison = peek()?.kind === 'symbol' && ['=','<>','!=','<','<=','>','>='].includes(peek().value) && peek().value;
    if (comparison) {
      at++;
      return { type:'binary',op:comparison === '!=' ? '<>' : comparison,left:scalar(left),right:scalar(sum()),bool:true };
    }
    if (word('IS')) {
      const not = word('NOT');
      need(word('NULL'),'NULL');
      return { type:'null-test',value:scalar(left),not,bool:true };
    }
    const not = word('NOT');
    if (word('IN')) {
      need(symbol('('),'(');
      if (isWord('SELECT')) fail('Subqueries are not supported. Use a CTE and a join.');
      const items = list(value);
      need(symbol(')'),')');
      return { type:'in',value:scalar(left),items,not,bool:true };
    }
    if (word('BETWEEN')) {
      const low = scalar(sum());
      need(word('AND'),'AND');
      return { type:'between',value:scalar(left),low,high:scalar(sum()),not,bool:true };
    }
    if (word('LIKE')) return { type:'like',value:scalar(left),pattern:scalar(sum()),not,bool:true };
    if (not) fail('Use NOT with IN, BETWEEN or LIKE after a value.');
    return left;
  }
  function chain(next,ops) {
    let node = next();
    while (peek()?.kind === 'symbol' && ops.includes(peek().value)) {
      const op = tokens[at++].value;
      node = { type:'binary',op,left:scalar(node),right:scalar(next()) };
    }
    return node;
  }
  function sum() { return chain(product,['+','-']); }
  function product() { return chain(unary,['*','/','%']); }
  function unary() {
    if (symbol('+')) return nested(() => scalar(unary()));
    return symbol('-') ? nested(() => ({ type:'negative',value:scalar(unary()) })) : primary();
  }
  function primary() {
    const token = peek();
    if (!token) fail('The statement ends too early.');
    if (token.kind === 'number' || token.kind === 'text') {
      at++;
      return { type:token.kind,value:token.value };
    }
    if (symbol('(')) {
      if (isWord('SELECT')) fail('Subqueries are not supported. Use a CTE and a join.');
      const inner = either();
      need(symbol(')'),')');
      return { type:'group',value:inner,bool:inner.bool };
    }
    if (token.kind !== 'word') fail(`${shown()} is not supported here.`);
    if (word('NULL')) return { type:'null' };
    if (word('CASE')) return choice();
    if (isSymbol('(',1)) return call();
    const first = name('a column or value');
    if (!symbol('.')) return { type:'column',name:first };
    const column = name('a column');
    if (isSymbol('(') || isSymbol('.')) fail(`Use alias.column. "${first}.${column}" cannot be called or extended.`);
    return { type:'column',source:first,name:column };
  }
  function choice() {
    return nested(() => {
      const subject = isWord('WHEN') ? null : value();
      const branches = [];
      while (word('WHEN')) {
        const when = subject ? value() : condition(either());
        need(word('THEN'),'THEN');
        branches.push([when,value()]);
      }
      if (!branches.length) fail('CASE needs at least one WHEN.');
      const otherwise = word('ELSE') ? value() : null;
      need(word('END'),'END');
      return { type:'case',subject,branches,otherwise };
    });
  }
  function dataType() {
    const type = peek()?.upper;
    at++;
    if (['INT','BIGINT','FLOAT','DATE'].includes(type)) return type.toLowerCase();
    const size = max => {
      need(symbol('('),'(');
      const length = integer('the type size');
      if (length < 1 || length > max) fail(`Use a type size from 1 to ${max}.`);
      return length;
    };
    if (['DECIMAL','NUMERIC'].includes(type)) {
      const precision = size(38);
      const scale = symbol(',') ? integer('the scale') : 0;
      need(symbol(')'),')');
      if (scale > precision) fail('The decimal scale exceeds its precision.');
      return `decimal(${precision},${scale})`;
    }
    if (['VARCHAR','CHAR','NVARCHAR'].includes(type)) {
      const length = size(200);
      need(symbol(')'),')');
      return `${type.toLowerCase()}(${length})`;
    }
    return fail('Convert to int, bigint, float, date, decimal, char or varchar.');
  }
  function call() {
    const fn = tokens[at].upper;
    const label = tokens[at].value.slice(0,40);
    at += 2;
    return nested(() => {
      const close = node => { need(symbol(')'),')'); return node; };
      if (fn === 'CAST') {
        const input = value();
        need(word('AS'),'AS');
        return close({ type:'cast',value:input,to:dataType() });
      }
      if (fn === 'CONVERT') {
        const to = dataType();
        need(symbol(','),'a comma');
        const input = value();
        return close({ type:'cast',value:input,to,style:symbol(',') ? integer('the style') : undefined });
      }
      if (Object.hasOwn(dated,fn)) {
        const part = peek()?.upper;
        if (!dateparts.has(part)) fail(`Use ${[...dateparts].join(', ').toLowerCase()} as the ${fn} part.`);
        at++;
        const args = [];
        while (symbol(',')) args.push(value());
        if (args.length !== dated[fn]) fail(`${fn} has the wrong number of arguments.`);
        return close({ type:'call',fn,part:part.toLowerCase(),args });
      }
      if (aggregates.has(fn)) {
        if (['COUNT','COUNT_BIG'].includes(fn) && symbol('*')) return window({ ...close({ type:'aggregate',fn,args:[] }) });
        const distinct = word('DISTINCT');
        return window(close({ type:'aggregate',fn,distinct,args:[value()] }));
      }
      const bounds = Object.hasOwn(rankings,fn) ? rankings[fn] : Object.hasOwn(scalars,fn) ? scalars[fn] :
        fail(`${label} is not an available function.`);
      const args = isSymbol(')') ? [] : list(value);
      if (args.length < bounds[0] || args.length > bounds[1]) fail(`${fn} has the wrong number of arguments.`);
      close();
      if (!Object.hasOwn(rankings,fn)) return { type:'call',fn,args };
      const node = window({ type:'ranking',fn,args });
      if (!node.over?.order.length) fail(`${fn} needs OVER (ORDER BY …).`);
      return node;
    });
  }
  function window(node) {
    if (!word('OVER')) return node;
    need(symbol('('),'(');
    const over = { partition:[],order:[] };
    if (word('PARTITION')) {
      need(word('BY'),'BY');
      over.partition = list(value);
    }
    if (word('ORDER')) over.order = ordering();
    if (word('ROWS')) {
      if (!over.order.length || node.type === 'ranking') fail('A ROWS frame needs an aggregate with ORDER BY.');
      const edge = () => {
        if (word('CURRENT')) { need(word('ROW'),'ROW'); return 'CURRENT ROW'; }
        const size = word('UNBOUNDED') ? 'UNBOUNDED' : integer('the frame');
        return `${size} ${word('PRECEDING') ? 'PRECEDING' : need(word('FOLLOWING'),'PRECEDING or FOLLOWING') && 'FOLLOWING'}`;
      };
      if (word('BETWEEN')) {
        const start = edge();
        need(word('AND'),'AND');
        over.frame = `ROWS BETWEEN ${start} AND ${edge()}`;
      } else over.frame = `ROWS ${edge()}`;
    }
    need(symbol(')'),')');
    return { ...node,over };
  }
  function ordering() {
    need(word('BY'),'BY');
    return list(() => {
      const item = value();
      const descending = word('DESC');
      if (!descending) word('ASC');
      return { value:item,descending };
    });
  }
  function alias(what) {
    if (word('AS')) return name(what);
    return peek()?.kind === 'word' && !reserved.has(peek().upper) ? name(what) : undefined;
  }
  function source() {
    const first = name('a table');
    if (isSymbol('(')) fail(`${first} is not an available table.`);
    const second = symbol('.') ? name('a table') : undefined;
    if (isSymbol('.') || isSymbol('(')) fail('Use schema.object for tables and views in this database.');
    return { object:second ? `${first}.${second}` : undefined,cte:second ? undefined : first,alias:alias('a table alias') };
  }
  function select() {
    need(word('SELECT'),'SELECT');
    const node = { distinct:word('DISTINCT'),joins:[] };
    if (word('TOP')) {
      const wrapped = symbol('(');
      node.top = integer('TOP');
      if (wrapped) need(symbol(')'),')');
      if (node.top < 1) fail('Use TOP with 1 or more rows.');
      if (isWord('PERCENT') || isWord('WITH')) fail('TOP PERCENT and WITH TIES are not supported.');
    }
    node.items = list(() => {
      if (symbol('*')) return { star:true };
      if (peek()?.kind === 'word' && isSymbol('.',1) && isSymbol('*',2)) {
        const from = name('a table alias');
        at += 2;
        return { star:true,source:from };
      }
      return { value:value(),alias:alias('a column alias') };
    });
    need(word('FROM'),'FROM');
    node.from = source();
    for (;;) {
      const left = word('LEFT');
      if (left) word('OUTER');
      else if (word('INNER')) need(isWord('JOIN'),'JOIN');
      if (!word('JOIN')) {
        if (left) fail('Expected JOIN after LEFT.');
        break;
      }
      const joined = source();
      need(word('ON'),'ON');
      node.joins.push({ left,source:joined,on:condition(either()) });
      if (node.joins.length > 6) fail('Use at most six joins.');
    }
    if (word('WHERE')) node.where = condition(either());
    if (word('GROUP')) { need(word('BY'),'BY'); node.group = list(value); }
    if (word('HAVING')) node.having = condition(either());
    if (word('ORDER')) node.order = ordering();
    return node;
  }

  if (!isWord('SELECT') && !isWord('WITH')) fail('Only one SELECT statement can run here.');
  const ctes = [];
  if (word('WITH')) {
    do {
      const label = name('a CTE name');
      need(word('AS'),'AS');
      need(symbol('('),'(');
      ctes.push({ name:label,select:select() });
      need(symbol(')'),')');
      if (ctes.length > 4) fail('Use at most four CTEs.');
    } while (symbol(','));
  }
  const main = select();
  symbol(';');
  if (peek()) fail(tokens[at - 1].value === ';' ? 'Submit one statement at a time.' :
    `${shown()} is not supported after this SELECT.`);
  return { ctes,main };
}

const lower = value => value.toLowerCase();
const joinText = (pairs,a,b) => pairs.map(pair => `${a}.${pair[0]} = ${b}.${pair[1]}`).join(' AND ');

export function compileSelect(text,metadata) {
  if (typeof text !== 'string' || text.length > maxText) fail('Use at most 4,000 SQL characters.');
  if (!text.trim()) fail('Enter a SELECT statement.');
  const tree = parse(tokenize(text));
  const parameters = [];
  const objects = new Set();
  const columns = new Set();
  const joins = [];
  const notes = new Set();
  const ctes = new Map();

  const parameter = value => {
    let found = parameters.find(item => item.value === value);
    if (!found) parameters.push(found = { name:`p${parameters.length}`,value });
    return `@${found.name}`;
  };

  function open(source) {
    let entry;
    if (source.object) {
      const table = metadata.tables.find(item => lower(item.name) === lower(source.object));
      if (!table) fail(`${source.object} is not an available table or view.`);
      objects.add(table.name);
      entry = { object:table.name,key:table.key,text:table.name.split('.').map(ident).join('.'),
        columns:new Map(table.columns.map(col => [lower(col.name),{ name:col.name,origin:{ object:table.name,column:col.name } }])) };
    } else {
      const cte = ctes.get(lower(source.cte));
      if (!cte) fail(`${source.cte} is not a CTE. Use schema.object for tables and views.`);
      entry = { text:ident(cte.name),columns:cte.columns,cte:cte.name };
    }
    entry.name = source.alias ?? entry.cte ?? entry.object.split('.')[1];
    if (source.alias) entry.text += ` AS ${ident(source.alias)}`;
    entry.aliased = Boolean(source.alias);
    return entry;
  }

  // Joins must follow a catalog foreign key (all of its columns) or a documented business key.
  function basis(added,earlier,condition) {
    const equalities = [];
    const collect = node => {
      if (node.type === 'group') collect(node.value);
      else if (node.type === 'binary' && node.op === 'AND') { collect(node.left); collect(node.right); }
      else if (node.type === 'binary' && node.op === '=' && node.left.type === 'column' && node.right.type === 'column') {
        const sides = [node.left,node.right].map(column => locate(column,[...earlier,added]));
        const own = sides.findIndex(side => side.source === added);
        if (own >= 0 && sides[1 - own].source !== added) equalities.push({ own:sides[own],other:sides[1 - own] });
      }
    };
    collect(condition);
    const known = [...metadata.relationships,...businessLinks];
    const matches = (edge,child,parent,pairs) => edge.pairs.every(pair => pairs.some(eq =>
      eq[child].origin?.object === edge.child && eq[child].origin.column === pair.child &&
      eq[parent].origin?.object === edge.parent && eq[parent].origin.column === pair.parent));
    for (const other of earlier) {
      const pairs = equalities.filter(eq => eq.other.source === other);
      if (!pairs.length) continue;
      for (const edge of known) {
        const forward = matches(edge,'own','other',pairs);
        if (!forward && !matches(edge,'other','own',pairs)) continue;
        const keys = metadata.tables.find(table => table.name === edge.child).key;
        const one = edge.one || (keys.length === edge.pairs.length && edge.pairs.every(pair => keys.includes(pair.child)));
        joins.push({ left:other.object ?? other.cte,right:added.object ?? added.cte,basis:edge.name ?? 'Shared business key' });
        return { child:forward ? added : other,parent:forward ? other : added,one };
      }
      if ((added.cte || other.cte) && pairs.some(eq => !eq.own.origin || !eq.other.origin ||
          (eq.own.origin.object === eq.other.origin.object && eq.own.origin.column === eq.other.origin.column))) {
        joins.push({ left:other.object ?? other.cte,right:added.object ?? added.cte,basis:'CTE columns' });
        return null;
      }
    }
    const options = earlier.flatMap(other => known.flatMap(edge => {
      if (edge.child === added.object && edge.parent === other.object) {
        return [joinText(edge.pairs.map(pair => [pair.child,pair.parent]),added.name,other.name)];
      }
      return edge.parent === added.object && edge.child === other.object ?
        [joinText(edge.pairs.map(pair => [pair.parent,pair.child]),added.name,other.name)] : [];
    }));
    return fail(options.length ? `Join ${added.name} through its foreign key: ${options.slice(0,3).join(', or ')}.` :
      `No relationship links ${added.object ?? added.cte} to the earlier tables on these columns. Join through a shared parent table.`);
  }

  function locate(column,sources) {
    const candidates = column.source ? sources.filter(item => lower(item.name) === lower(column.source)) : sources;
    if (!candidates.length) fail(`${column.source} is not a table or alias in this SELECT.`);
    const found = candidates.filter(item => item.columns.has(lower(column.name)));
    if (!found.length) fail(`${column.source ? `${column.source}.` : ''}${column.name} is not a column of ${candidates.map(item => item.object ?? item.cte).join(', ')}.`);
    if (found.length > 1) fail(`${column.name} exists in more than one table. Add its alias.`);
    return { source:found[0],...found[0].columns.get(lower(column.name)) };
  }

  function build(node,outer) {
    const sources = [];
    const add = source => {
      const entry = open(source);
      if (sources.some(item => lower(item.name) === lower(entry.name))) fail(`Give ${entry.name} a different alias.`);
      return entry;
    };
    sources.push(add(node.from));
    const edges = [];
    const measured = new Set();

    // mode.aggregate and mode.window state whether those calls are legal at this point in the statement.
    function write(expression,mode) {
      const next = child => write(child,mode);
      switch (expression.type) {
        case 'number': return expression.value;
        case 'text': return parameter(expression.value);
        case 'null': return 'NULL';
        case 'group': return `(${next(expression.value)})`;
        case 'not': return `NOT ${next(expression.value)}`;
        case 'negative': {
          const inner = next(expression.value);
          return inner.startsWith('-') ? `-(${inner})` : `-${inner}`;
        }
        case 'binary': return `${next(expression.left)} ${expression.op} ${next(expression.right)}`;
        case 'null-test': return `${next(expression.value)} IS ${expression.not ? 'NOT ' : ''}NULL`;
        case 'in': return `${next(expression.value)} ${expression.not ? 'NOT ' : ''}IN (${expression.items.map(next).join(', ')})`;
        case 'between': return `${next(expression.value)} ${expression.not ? 'NOT ' : ''}BETWEEN ${next(expression.low)} AND ${next(expression.high)}`;
        case 'like': return `${next(expression.value)} ${expression.not ? 'NOT ' : ''}LIKE ${next(expression.pattern)}`;
        case 'cast': return expression.style === undefined ? `CAST(${next(expression.value)} AS ${expression.to})` :
          `CONVERT(${expression.to}, ${next(expression.value)}, ${expression.style})`;
        case 'case': return `CASE${expression.subject ? ` ${next(expression.subject)}` : ''}${expression.branches
          .map(([when,then]) => ` WHEN ${next(when)} THEN ${next(then)}`).join('')}${expression.otherwise ? ` ELSE ${next(expression.otherwise)}` : ''} END`;
        case 'call': return `${expression.fn}(${[...(expression.part ? [expression.part] : []),...expression.args.map(next)].join(', ')})`;
        case 'column': {
          const found = locate(expression,mode.sources ?? sources);
          if (found.origin && found.source.object) columns.add(`${found.origin.object}.${found.origin.column}`);
          mode.seen?.add(found.source);
          return expression.source ? `${ident(found.source.name)}.${ident(found.name)}` : ident(found.name);
        }
        case 'aggregate':
        case 'ranking': {
          const { over } = expression;
          if (over ? !mode.window : !mode.aggregate) {
            fail(`${expression.fn} cannot be used in ${mode.place}.`);
          }
          const inner = { place:`another ${over ? 'window function' : 'aggregate'}`,aggregate:over && mode.aggregate,
            seen:!over && !expression.distinct && ['SUM','AVG','COUNT','COUNT_BIG'].includes(expression.fn) ? measured : undefined };
          const args = expression.type === 'aggregate' && !expression.args.length ? '*' :
            `${expression.distinct ? 'DISTINCT ' : ''}${expression.args.map(item => write(item,inner)).join(', ')}`;
          let averaged = expression.fn === 'AVG' ? expression.args[0] : undefined;
          while (averaged?.type === 'group') averaged = averaged.value;
          if (averaged?.type === 'column') {
            const { origin } = locate(averaged,sources);
            const type = metadata.tables.find(table => table.name === origin?.object)?.columns.find(col => col.name === origin.column).type;
            if (['int','bigint'].includes(type)) notes.add(`AVG of ${averaged.name} drops fractions because the column holds whole numbers. Cast it to decimal to keep them.`);
          }
          if (!over) return `${expression.fn}(${args})`;
          const parts = [];
          if (over.partition.length) parts.push(`PARTITION BY ${over.partition.map(item => write(item,inner)).join(', ')}`);
          if (over.order.length) parts.push(`ORDER BY ${over.order.map(item => direction(item,write(item.value,inner))).join(', ')}`);
          if (over.frame) parts.push(over.frame);
          return `${expression.fn}(${args}) OVER (${parts.join(' ')})`;
        }
        default: return fail('Unsupported SQL expression.');
      }
    }
    const direction = (item,written) => `${written}${item.descending ? ' DESC' : ''}`;

    const lines = [`FROM ${sources[0].text}`];
    for (const join of node.joins) {
      const added = add(join.source);
      const edge = basis(added,sources,join.on);
      if (edge) edges.push(edge);
      sources.push(added);
      lines.push(`${join.left ? 'LEFT' : 'INNER'} JOIN ${added.text} ON ${write(join.on,{ place:'ON' })}`);
    }
    if (node.where) lines.push(`WHERE ${write(node.where,{ place:'WHERE' })}`);
    if (node.group) lines.push(`GROUP BY ${node.group.map(item => write(item,{ place:'GROUP BY' })).join(', ')}`);
    if (node.having) lines.push(`HAVING ${write(node.having,{ place:'HAVING',aggregate:true })}`);

    const output = new Map();
    const emit = (label,written,origin,plain) => {
      if (output.has(lower(label))) fail(`Name each output column once. "${label}" is repeated.`);
      output.set(lower(label),{ name:label,origin });
      return plain ? written : `${written} AS ${ident(label)}`;
    };
    const items = node.items.flatMap((item,index) => {
      if (item.star) {
        const chosen = item.source ? sources.filter(entry => lower(entry.name) === lower(item.source)) : sources;
        if (!chosen.length) fail(`${item.source} is not a table or alias in this SELECT.`);
        return chosen.flatMap(entry => [...entry.columns.values()].map(col => {
          if (entry.object) columns.add(`${entry.object}.${col.name}`);
          return emit(col.name,`${sources.length > 1 || entry.aliased ? `${ident(entry.name)}.` : ''}${ident(col.name)}`,col.origin,true);
        }));
      }
      const written = write(item.value,{ place:'SELECT',aggregate:true,window:true });
      const found = item.value.type === 'column' ? locate(item.value,sources) : undefined;
      const label = item.alias ?? found?.name ?? `${lower(item.value.fn ?? 'column')}_${index + 1}`;
      return [emit(label,written,found?.origin,found && label === found.name)];
    });

    let order = node.order?.map(item => {
      if (['number','text','null'].includes(item.value.type)) fail('Order by a column name or alias.');
      const label = item.value.type === 'column' && !item.value.source && output.get(lower(item.value.name));
      return direction(item,label ? ident(label.name) : write(item.value,{ place:'ORDER BY',aggregate:true,window:true }));
    });
    const [only] = sources;
    const flat = sources.length === 1 && only.key && !node.group && !node.distinct && !node.having &&
      !node.items.some(item => item.value && /"(aggregate|ranking)"/.test(JSON.stringify(item.value)));
    if (outer && flat) {
      const sorted = new Set((node.order ?? []).filter(item => item.value.type === 'column').map(item =>
        lower(output.get(lower(item.value.name))?.origin?.column ?? item.value.name)));
      // An output alias can hide the key column, so tie-breakers are added only while the names still agree.
      const extra = only.key.filter(key => !sorted.has(lower(key)) &&
        (!output.has(lower(key)) || output.get(lower(key)).origin?.column === key));
      order = [...(order ?? []),...extra.map(key => `${only.aliased ? `${ident(only.name)}.` : ''}${ident(key)}`)];
    }
    if (!outer && order && !node.top) fail('ORDER BY inside a CTE needs TOP.');
    if (order?.length) lines.push(`ORDER BY ${order.join(', ')}`);

    for (const start of measured) {
      const reached = new Set([start]);
      const queue = [start];
      while (queue.length) {
        const here = queue.pop();
        for (const edge of edges) {
          const other = edge.child === here ? edge.parent : edge.parent === here ? edge.child : undefined;
          if (!other || reached.has(other)) continue;
          if (other === edge.child && !edge.one) {
            notes.add(`Rows of ${start.object} can repeat once per ${other.object} row, so its totals may count a value more than once.`);
          }
          reached.add(other);
          queue.push(other);
        }
      }
    }
    const top = outer ? Math.min(node.top ?? rowLimit,rowLimit) : node.top;
    return { columns:output,
      text:[`SELECT ${node.distinct ? 'DISTINCT ' : ''}${top ? `TOP (${top}) ` : ''}${items.join(', ')}`,...lines].join('\n') };
  }

  const heads = tree.ctes.map(cte => {
    if (ctes.has(lower(cte.name))) fail(`Name the CTE ${cte.name} once.`);
    const built = build(cte.select,false);
    ctes.set(lower(cte.name),{ name:cte.name,columns:built.columns });
    return `${ident(cte.name)} AS (\n${built.text}\n)`;
  });
  const main = build(tree.main,true);
  return { statement:`${heads.length ? `WITH ${heads.join(', ')}\n` : ''}${main.text}`,parameters,
    objects:[...objects].sort(),columns:[...columns].sort(),joins,notes:[...notes],
    output:[...main.columns.values()].map(col => col.name) };
}
