// SQL Workspace: saved examples, manual SQL and Ask AI. Shared helpers come from studio.js.
export function createWorkspace({ node,group,button,label,select,dataGrid,api }) {
  const sqlEditor = (attributes = {}) => node('textarea','',{ spellcheck:'false',maxlength:'4000',autocomplete:'off',...attributes });
  const muted = text => node('p',text,{ class:'muted' });

  function showResults(output,data) {
    output.replaceChildren(node('p',`${data.rows.length} ${data.rows.length === 1 ? 'row' : 'rows'} · ${data.durationMs} ms${data.truncated ? ' · truncated at 100 rows' : ''}`,
      { role:'status',class:'muted' }),dataGrid(data.columns,data.rows,'Query results'));
  }

  function runner(editor,extra = []) {
    const output = group('stack');
    let current;
    const cancel = button('Cancel query',() => current?.abort());
    cancel.disabled = true;
    const run = button('Run query',async () => {
      current = new AbortController();
      run.disabled = true;
      cancel.disabled = false;
      output.replaceChildren(node('p','Running query…',{ role:'status' }));
      try {
        showResults(output,await api('query',{ text:editor.value },current.signal));
      } catch (error) {
        output.replaceChildren(node('p',error.name === 'AbortError' ? 'Query cancelled.' : error.message,{ role:'alert' }));
      } finally {
        run.disabled = false;
        cancel.disabled = true;
      }
    },'primary');
    return [group('toolbar',run,cancel,...extra),output];
  }

  function saved(samples,openManual) {
    const editor = sqlEditor({ readonly:'' });
    const choice = select(samples.map((sample,i) => [String(i),sample.label]),'0');
    const show = () => { editor.value = samples[Number(choice.value)].text; };
    choice.addEventListener('change',show);
    show();
    return group('panel stack',group('toolbar',label('Saved example',choice)),label('SQL statement',editor),
      ...runner(editor,[button('Edit as manual SQL',() => openManual(editor.value))]));
  }

  function manual() {
    const editor = sqlEditor({ placeholder:'SELECT …' });
    editor.value = 'SELECT sale_id, sale_date, total_amount\nFROM oltp.Sales\nORDER BY sale_date';
    const panel = group('panel stack',label('SQL statement',editor),
      muted('One SELECT over oltp, dw and etl.LoadRun, with joins on foreign keys, grouping, CTEs and window functions. Results stop at 100 rows.'),
      ...runner(editor));
    return { panel,editor };
  }

  function askPanel() {
    const question = node('textarea','',{ rows:'2',maxlength:'500',class:'question',placeholder:'Which customers generated the highest net sales?' });
    const change = node('input','',{ maxlength:'500',placeholder:'Only show the top two customers.' });
    const editor = sqlEditor();
    const state = node('p','',{ role:'status',class:'ask-state' });
    const setup = group('notice');
    const details = group('stack');
    const review = group('stack');
    const output = group('stack');
    const work = group('ask-work');
    let revision = 0; // Any edit or new request makes older responses irrelevant.
    let approval; // Server review of the exact text now in the editor.
    let current;
    let timer;
    let ready = false;
    let clarifying = false;
    let expiry;
    let edited = false;

    const say = (stage,text = '',error = false) => {
      state.replaceChildren(node('strong',stage),...(text ? [` ${text}`] : []));
      state.dataset.error = String(error);
    };
    const generateButton = button('Generate SQL',() => ask(question.value,false),'primary');
    const refineButton = button('Refine SQL',() => ask(change.value,true));
    const run = button('Approve and run',execute,'primary');
    const stop = button('Cancel',() => current?.abort());
    const controls = () => {
      generateButton.disabled = refineButton.disabled = !ready || Boolean(current);
      run.disabled = !approval || Boolean(current);
      stop.disabled = !current;
      editor.readOnly = Boolean(current);
    };
    const withdraw = () => {
      approval = undefined;
      clearTimeout(timer);
      clearTimeout(expiry);
      revision++;
    };
    const accept = data => {
      approval = data;
      expiry = setTimeout(() => {
        if (approval !== data || current) return;
        withdraw();
        check();
      },9 * 60 * 1000);
    };

    async function busy(work) {
      current = new AbortController();
      controls();
      try { return await work(current.signal); }
      finally { current = undefined; controls(); }
    }

    function showReview(data) {
      const list = node('ul','',{ class:'facts' });
      const fact = text => list.append(node('li',text));
      fact(`Reads ${data.objects.join(', ')}`);
      for (const join of data.joins) fact(`Join ${join.left} to ${join.right} · ${join.basis}`);
      fact(`Returns ${data.columns.map(col => `${col.name} ${col.type}`).join(', ')}`);
      for (const note of data.notes) list.append(node('li',note,{ class:'caution' }));
      const exact = node('details');
      exact.append(node('summary','Exact statement for SQL Server'),node('pre',data.statement),
        data.parameters.length ? node('pre',data.parameters.map(item => `@${item.name} = '${item.value}'`).join('\n')) : muted('No parameters.'));
      review.replaceChildren(list,exact);
    }

    // Validates the current text on the server and obtains an approval bound to it.
    async function check(quiet = false) {
      withdraw();
      controls();
      const mine = revision;
      const text = editor.value;
      if (!quiet) {
        review.replaceChildren();
        if (!text.trim()) return say('No SQL to review.');
        say('Checking',`${edited ? 'your edited' : 'the'} SQL…`);
      }
      try {
        const data = await api('ai/review',{ text });
        if (mine !== revision) return;
        accept(data);
        showReview(data);
        if (!quiet) say('Ready for review.',`${edited ? 'Your edited' : 'The'} SQL is valid and has not run.`);
      } catch (error) {
        if (mine === revision && !quiet) say('Not runnable.',error.message,true);
      }
      controls();
    }

    editor.addEventListener('input',() => {
      edited = true;
      withdraw();
      controls();
      review.replaceChildren();
      output.replaceChildren();
      say('Edited.','Earlier approval withdrawn.');
      timer = setTimeout(check,600);
    });

    function showContext(context) {
      const box = node('details','',{ class:'schema-context' });
      const count = (size,word) => `${size} ${word}${size === 1 ? '' : 's'}`;
      box.append(node('summary',`Schema context · ${count(context.objects.length,'object')}, ${count(context.relationships.length,'relationship')}, ${count(context.examples.length,'example')}`));
      const items = node('ul','',{ class:'facts' });
      for (const item of context.objects) {
        const li = node('li');
        li.append(node('code',item.name),` ${item.reasons.join(', ')}${item.similarity === null ? '' : ` · cosine ${item.similarity.toFixed(2)}`}`,
          node('small',item.columns.join(', ')));
        items.append(li);
      }
      box.append(items);
      if (context.relationships.length) {
        const links = node('ul','',{ class:'facts' });
        for (const edge of context.relationships) links.append(node('li',`${edge.pairs.map(pair =>
          `${edge.child}.${pair.child} = ${edge.parent}.${pair.parent}`).join(' AND ')} · ${edge.name}`));
        box.append(node('h3','Relationships'),links);
      }
      if (context.definitions.length) box.append(node('h3','Definitions'),...context.definitions.map(item => node('p',item.text)));
      if (context.examples.length) box.append(node('h3','Similar vetted examples'),
        ...context.examples.flatMap(item => [node('p',item.question),node('pre',item.sql)]));
      box.append(muted(`Retrieved in ${context.durationMs} ms with ${context.embedding.split('@')[0]}. Cosine similarity ranks this context. It does not measure whether the SQL is right.`));
      return box;
    }

    async function ask(text,follow) {
      const sql = follow ? editor.value : '';
      withdraw();
      const mine = revision;
      output.replaceChildren();
      review.replaceChildren();
      if (!follow) { work.hidden = true; details.replaceChildren(); }
      await busy(async signal => {
        try {
          say('Retrieving','relevant schema…');
          const context = await api('ai/context',{ question:text,follow:follow || clarifying,sql },signal);
          const shown = showContext(context);
          details.replaceChildren(shown);
          say('Generating','SQL from the retrieved schema…');
          const result = await api('ai/generate',{ context:context.id },signal);
          if (mine !== revision) return;
          clarifying = result.outcome === 'clarify';
          const timing = result.attempts ? `${result.model} · ${(result.durationMs / 1000).toFixed(1)} s${result.attempts > 1 ? ' · corrected once after validation' : ''}` : '';
          if (result.outcome === 'query' || (result.outcome === 'invalid' && result.sql)) {
            editor.value = result.sql;
            edited = false;
            work.hidden = false;
          } else if (follow && result.outcome !== 'query') editor.value = sql;
          const notes = [];
          if (result.explanation) notes.push(node('p',result.explanation));
          if (result.assumptions?.length) {
            const list = node('ul','',{ class:'facts' });
            for (const item of result.assumptions) list.append(node('li',item));
            notes.push(node('h3','Assumptions'),list);
          }
          if (timing) notes.push(muted(timing));
          if (result.outcome === 'query') {
            details.replaceChildren(node('h2','How the question was read'),...notes,shown);
            accept(result.review);
            showReview(result.review);
            say('Ready for review.','The SQL is valid and has not run.');
            change.value = '';
            editor.scrollTop = 0;
          } else if (result.outcome === 'clarify') {
            details.replaceChildren(...notes,shown);
            say('One detail is needed.',`${result.clarification} Add the answer to the question and generate again.`);
          } else if (result.outcome === 'unsupported') {
            details.replaceChildren(...notes,shown);
            say('Not supported.','No SQL was generated for this request.',true);
          } else {
            details.replaceChildren(shown);
            say('The generated SQL failed validation.',`${result.message} ${result.sql ? 'Edit the SQL or rephrase the question.' : 'Try again or rephrase the question.'}`,true);
          }
          if (follow && result.outcome !== 'query' && result.outcome !== 'invalid') check(true);
        } catch (error) {
          if (error.name === 'AbortError') say('Cancelled.','Nothing was run.');
          else say('Generation stopped.',error.message,true);
          if (follow && sql) check(true);
        }
      });
    }

    async function execute() {
      const used = approval;
      const text = editor.value;
      withdraw();
      output.replaceChildren();
      await busy(async signal => {
        say('Running','the approved SQL…');
        try {
          const data = await api('ai/run',{ text,review:used.id },signal);
          say('Results.','From SQL Server, using the read-only identity.');
          showResults(output,data);
          output.scrollIntoView({ block:'nearest' });
        } catch (error) {
          if (error.name === 'AbortError') say('Cancelled.','The query was stopped.');
          else say('The query did not complete.',error.message,true);
        }
      });
      check(true);
    }

    async function prepare() {
      setup.hidden = false;
      setup.replaceChildren(muted('Checking the schema index…'));
      try {
        const status = await api('ai/status');
        const problems = [];
        if (status.index.state !== 'ready') problems.push(node('p',`Schema index ${status.index.state}. ${status.index.reasons.join(' ')}`),
          button('Build schema index',async event => {
            event.target.disabled = true;
            event.target.textContent = 'Building…';
            try { await api('ai/index',{}); await prepare(); }
            catch (error) { setup.replaceChildren(node('p',error.message,{ role:'alert' }),button('Try again',prepare)); }
          }));
        if (!status.provider.configured) problems.push(node('p','No model provider is configured. Saved examples and manual SQL still work.'));
        ready = !problems.length;
        setup.hidden = ready;
        setup.replaceChildren(...problems);
      } catch (error) {
        setup.replaceChildren(node('p',error.message,{ role:'alert' }),button('Try again',prepare));
      }
      controls();
    }

    const submitOnEnter = (input,action) => input.addEventListener('keydown',event => {
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      if (!action.disabled) action.click();
    });
    submitOnEnter(question,generateButton);
    submitOnEnter(change,refineButton);
    question.addEventListener('input',() => { if (!question.value.trim()) clarifying = false; });

    work.hidden = true;
    work.append(label('SQL statement',editor),group('toolbar',run),review,
      group('refine',label('Change it in plain English',change),refineButton));
    controls();
    prepare();
    return group('panel stack',setup,label('Question',question),group('toolbar',generateButton,stop,state),
      group('ask-grid',work,details),output);
  }

  let parts;
  let mode = 'saved';
  return {
    reset() { parts = undefined; mode = 'saved'; },
    async view(role) {
      const samples = parts?.samples ?? await api('examples');
      if (!parts) {
        parts = { samples,manual:manual() };
        parts.saved = saved(samples,text => { parts.manual.editor.value = text; show('manual'); parts.manual.editor.focus(); });
        if (role === 'operator') parts.ask = askPanel();
      }
      const holder = group('');
      const tabs = group('modes');
      tabs.setAttribute('role','group');
      tabs.setAttribute('aria-label','Workspace mode');
      const buttons = Object.entries({ saved:'Saved examples',manual:'Manual SQL',...(parts.ask ? { ask:'Ask AI' } : {}) })
        .map(([key,text]) => [key,button(text,() => show(key))]);
      function show(next) {
        mode = next;
        for (const [key,control] of buttons) control.setAttribute('aria-pressed',String(key === mode));
        holder.replaceChildren(mode === 'manual' ? parts.manual.panel : parts[mode]);
      }
      tabs.append(...buttons.map(([,control]) => control));
      show(mode);
      return group('stack',tabs,holder);
    },
  };
}
