import { businessLinks } from '../catalog.js';
import { visible } from './index.js';

const stop = new Set(`a an and are as at be by did do does each every find for from get give had has have how i in is it its list many
me much my of on only or our show tell than that the their them there these they this to us was we were what when where which who whose
will with you your all any per across between during most least top highest lowest first last more less`.split(/\s+/));
export const settings = { floor:0.22, objects:5, limit:8, examples:2, definitions:2 };

// Shortest foreign-key route between two objects in the same schema.
function path(from,to,relationships) {
  const queue = [[from]];
  const seen = new Set([from]);
  while (queue.length) {
    const route = queue.shift();
    const here = route.at(-1);
    if (here === to) return route;
    for (const edge of relationships) {
      const next = edge.child === here ? edge.parent : edge.parent === here ? edge.child : undefined;
      if (next && !seen.has(next)) {
        seen.add(next);
        queue.push([...route,next]);
      }
    }
  }
  return [];
}

export async function retrieve({ question,pinned = [],metadata,index,embedder }) {
  const scope = visible(metadata);
  const byName = new Map(scope.tables.map(table => [table.name,table]));
  const [vector] = await embedder.embed([question]);
  const words = question.replace(/[A-Za-z']+/g,word => stop.has(word.toLowerCase()) ? ' ' : word);
  const near = Object.fromEntries(['object','definition','example','relationship'].map(kind => [kind,index.nearest(vector,kind,6)]));
  const text = index.matching(words,'object',6);

  const found = new Map();
  const vote = (name,weight,reason) => {
    const entry = found.get(name) ?? { name,score:0,reasons:[] };
    entry.score += weight;
    if (reason) entry.reasons.push(reason);
    found.set(name,entry);
  };
  // Identifiers typed by the operator win outright. Rankings from the two searches are fused by position.
  const typed = new Set(question.toLowerCase().match(/[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)?/g) ?? []);
  for (const table of scope.tables) {
    const short = table.name.split('.')[1].toLowerCase();
    if (typed.has(table.name.toLowerCase()) || (/_|^(dim|fact)/.test(short) && typed.has(short))) vote(table.name,1,'named in the question');
  }
  for (const name of pinned) vote(name,1,'used by the previous query');
  near.object.forEach((row,i) => vote(row.name,1 / (6 + i),`semantic match ${i + 1}`));
  text.forEach((row,i) => vote(row.name,0.6 / (6 + i),`keyword match ${i + 1}`));
  const relevant = rows => rows.filter(row => row.similarity >= settings.floor);
  const definitions = relevant(near.definition).slice(0,settings.definitions);
  const examples = relevant(near.example).slice(0,settings.examples);
  for (const [i,row] of definitions.entries()) for (const name of row.objects) vote(name,0.6 / (6 + i),`defines ${row.name.toLowerCase()}`);
  for (const [i,row] of examples.entries()) for (const name of row.objects) vote(name,0.4 / (6 + i),'used by a similar example');
  for (const [i,row] of relevant(near.relationship).slice(0,3).entries()) for (const name of row.objects) vote(name,0.3 / (6 + i));

  const best = Math.max(...Object.values(near).flat().map(row => row.similarity));
  const sufficient = best >= settings.floor || [...found.values()].some(item => item.score >= 1);
  const ranked = [...found.values()].sort((a,b) => b.score - a.score || a.name.localeCompare(b.name));
  const chosen = new Map(ranked.slice(0,Math.max(settings.objects,pinned.length + 2)).map(item => [item.name,item]));

  // A fact holds only keys, so it needs its calendar and the dimension of any entity the question names.
  for (const fact of [...chosen.keys()].filter(name => byName.get(name).kind === 'Fact')) {
    for (const { child,parent } of scope.relationships) {
      if (child !== fact || chosen.has(parent) || chosen.size >= settings.limit) continue;
      const entity = parent.replace('dw.Dim','').toLowerCase();
      if (entity === 'date') chosen.set(parent,{ name:parent,reasons:[`calendar for ${fact}`] });
      else if (new RegExp(`\\b${entity}`,'i').test(question)) chosen.set(parent,{ name:parent,reasons:[`names the ${entity} in ${fact}`] });
    }
  }
  // The same entity exists in both layers. Supply the version that joins to the tables already chosen.
  for (const name of [...chosen.keys()]) for (const edge of businessLinks.filter(item => item.one)) {
    const other = edge.child === name ? edge.parent : edge.parent === name ? edge.child : undefined;
    if (!other || chosen.has(other) || chosen.size >= settings.limit) continue;
    if (scope.relationships.some(fk => (fk.child === other && chosen.has(fk.parent)) || (fk.parent === other && chosen.has(fk.child)))) {
      chosen.set(other,{ name:other,reasons:[`same entity as ${name}`] });
    }
  }
  // Add the tables that a join between the chosen tables must pass through.
  const names = [...chosen.keys()];
  for (const [i,from] of names.entries()) for (const to of names.slice(i + 1)) {
    if (from.split('.')[0] !== to.split('.')[0]) continue;
    for (const step of path(from,to,scope.relationships)) {
      if (!chosen.has(step) && chosen.size < settings.limit) chosen.set(step,{ name:step,reasons:['on the join path'] });
    }
  }
  const relationships = [...scope.relationships,...businessLinks].filter(edge => chosen.has(edge.child) && chosen.has(edge.parent));
  return { sufficient,
    objects:[...chosen.values()].map(item => ({ name:item.name,reasons:item.reasons.length ? item.reasons : ['related by a foreign key'],
      kind:byName.get(item.name).kind,similarity:near.object.find(row => row.name === item.name)?.similarity ?? null,
      columns:byName.get(item.name).columns })),
    relationships,
    definitions:definitions.map(row => ({ name:row.name,text:row.body })),
    examples:examples.map(row => ({ question:row.name,sql:row.body })),
    ranking:{ semantic:near.object.map(row => row.name),keyword:text.map(row => row.name),hybrid:ranked.map(item => item.name) },best };
}
