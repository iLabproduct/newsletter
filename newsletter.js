
const WEBFLOW_COLLECTION_ID = '664efa90d55ca5c7d86328ee'; // Newsletter collection
const TAGS_COLLECTION_ID     = '6656dab2debf85dabcdd1dbd'; // Tags collection
const TAG_FIELD_API          = 'tag'; // multi-reference field API slug in Newsletter
const WEBFLOW_TOKEN          = 'Bearer d6982fb5600be27b42c709b67690e8aff2e51ab20d5381c0c2f3232ce35f501a'; // <-- keep Bearer prefix
const POST_DELAY_MS          = 900;   // throttle per row to avoid rate limits
const AUTO_PUBLISH           = false; // set true if you want to publish after upload

const drop      = document.getElementById('draganddrop-div');
const selectBtn = document.getElementById('select-file');
const fileInput = document.getElementById('csv-input');
const statusEl  = document.getElementById('csv-status');

function log(msg){ statusEl.innerHTML += `<div>${msg}</div>`; }
function clearLog(){ statusEl.innerHTML = ''; }

function parseCSV(text){
  const rows = [];
  let row=[], field="", inQuotes=false;
  for (let i=0;i<text.length;i++){
    const c=text[i], n=text[i+1];
    if (inQuotes){
      if (c === '"' && n === '"'){ field += '"'; i++; }
      else if (c === '"'){ inQuotes=false; }
      else { field += c; }
    } else {
      if (c === '"'){ inQuotes=true; }
      else if (c === ','){ row.push(field); field=''; }
      else if (c === '\n'){ row.push(field); rows.push(row); row=[]; field=''; }
      else if (c === '\r'){ /* ignore */ }
      else { field += c; }
    }
  }
  row.push(field); rows.push(row);
  if (rows.length && rows[rows.length-1].every(x => x === '')) rows.pop();
  return rows;
}

/***********************
 * NORMALIZATION
 ***********************/
function slugify(input){
  if (!input) return '';
  return String(input)
    .trim().toLowerCase()
    .replace(/ı/g, 'i')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g,'')
    .replace(/[^a-z0-9]+/g,'-')
    .replace(/^-+|-+$/g,'');
}
function ensureUniqueSlug(base, used){
  let c = base || 'item', n = 2;
  while (used.has(c)) c = `${base}-${n++}`;
  used.add(c);
  return c;
}
function norm(h){
  return String(h||'')
    .toLowerCase()
    .replace(/ı/g,'i')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g,'')
    .replace(/\s+/g,' ')
    .trim();
}
function buildIdxMap(headerRow){
  const map={}; headerRow.forEach((h,i)=> map[norm(h)]=i);
  return map;
}
function getCell(row, idx, variants){
  for (const v of variants){
    const key = norm(v);
    if (key in idx){
      const val = row[idx[key]];
      if (val !== undefined) return String(val).trim();
    }
  }
  return '';
}
function splitTags(cell){
  if (!cell) return [];
  return cell.split(/[;,/|]\s*|\n+/g).map(s=>s.trim()).filter(Boolean);
}

/***********************
 * WEBFLOW API HELPERS
 ***********************/
const API_BASE = 'https://api.webflow.com/v2';

async function listAllCollectionItems(collectionId){
  const out = [];
  let offset = 0, limit = 100;
  while (true){
    const url = `${API_BASE}/collections/${collectionId}/items?limit=${limit}&offset=${offset}`;
    const res = await fetch(url, { headers:{ accept:'application/json', authorization: WEBFLOW_TOKEN }});
    if (!res.ok) throw new Error(`List items ${collectionId}: ${res.status}`);
    const data = await res.json();
    const items = data.items || data || [];
    if (!Array.isArray(items) || items.length === 0) break;
    out.push(...items);
    if (items.length < limit) break;
    offset += limit;
  }
  return out;
}

async function createItem(collectionId, payload){
  const res = await fetch(`${API_BASE}/collections/${collectionId}/items`, {
    method:'POST',
    headers:{
      accept:'application/json',
      'content-type':'application/json',
      authorization: WEBFLOW_TOKEN
    },
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (!res.ok){
    console.error('Create error payload:', payload, 'response:', data);
    throw new Error(`Create error ${res.status}: ${data?.message || JSON.stringify(data)}`);
  }
  return data;
}

async function publishItems(siteId, collectionId, itemIds){
  const res = await fetch(`${API_BASE}/sites/${siteId}/collections/${collectionId}/items/publish`, {
    method:'POST',
    headers:{
      accept:'application/json',
      'content-type':'application/json',
      authorization: WEBFLOW_TOKEN
    },
    body: JSON.stringify({ itemIds })
  });
  const data = await res.json();
  if (!res.ok){
    throw new Error(`Publish error ${res.status}: ${data?.message || JSON.stringify(data)}`);
  }
  return data;
}

/***********************
 * TAG LOOKUP
 ***********************/
function buildTagsLookup(items){
  const byName = new Map();
  const bySlug = new Map();
  for (const it of items){
    const fd = it.fieldData || {};
    const name = (fd.name || it.name || '').toString().trim();
    const slug = (fd.slug || it.slug || '').toString().trim();
    if (name) byName.set(name.toLowerCase(), it.id);
    if (slug) bySlug.set(slug.toLowerCase(), it.id);
  }
  return { byName, bySlug };
}
function tagsToIds(tagNames, lookup){
  const ids = [];
  for (const raw of tagNames){
    const nk = (raw||'').toString().trim().toLowerCase();
    const sk = slugify(raw);
    let id = lookup.byName.get(nk) || lookup.bySlug.get(sk);
    if (id) ids.push(id);
    else console.warn(`Tag not found: "${raw}" (slug "${sk}")`);
  }
  return ids;
}

async function processCSV(text){
  clearLog();
  const rows = parseCSV(text);
  if (!rows.length){ log('CSV is empty.'); return; }

  const header = rows[0];
  const idx    = buildIdxMap(header);
  const body   = rows.slice(1).filter(r => r.some(c => String(c||'').trim() !== ''));

  log('Loading existing slugs and tags…');

  // existing slugs (best effort, client-side)
  const existingItems = await listAllCollectionItems(WEBFLOW_COLLECTION_ID);
  const usedSlugs = new Set(
    existingItems.map(it => (it.fieldData?.slug || it.slug || '').toString()).filter(Boolean)
  );

  // tags lookup
  const tagItems = await listAllCollectionItems(TAGS_COLLECTION_ID);
  const tagsLookup = buildTagsLookup(tagItems);

  log(`Parsed ${body.length} rows. Starting creation…`);

  const createdIds = [];

  body.forEach((row, index) => {
    setTimeout(async () => {
      try {
        const jobTitle   = getCell(row, idx, ['İş Başlığı','Is Basligi','Name']);
        const isTuruRaw  = getCell(row, idx, ['İş Türü','Is Turu','is-turu']);
        const baseSlug   = slugify(jobTitle);
        const slug       = ensureUniqueSlug(baseSlug, usedSlugs);
        const featuredIn = getCell(row, idx, ['Featured']);
        const featured   = (typeof featuredIn === 'string')
          ? ['featured','true','yes','1','evet'].includes(featuredIn.toLowerCase())
          : !!featuredIn;

        const tagNames   = splitTags(isTuruRaw);
        const tagIds     = tagsToIds(tagNames, tagsLookup);

        const payload = {
          fieldData: {
            yil:                   getCell(row, idx, ['Tarih','Yıl','Yil']),
            newslettersayi:        getCell(row, idx, ['Newsletter Sayı','Newslettersayi']),
            slug,
            'is-turu':             isTuruRaw, // keep raw text if you store it
            name:                  jobTitle || getCell(row, idx, ['İş Başlığı']),
            aciklamarich:          getCell(row, idx, ['Açıklama','Aciklama','aciklamarich']),
            ekip:                  getCell(row, idx, ['Ekip']),
            'ilgilenen-kisiler':   getCell(row, idx, ['İlgilenen Kişiler','Ilgilenen Kisiler','ilgilenen-kisiler']),
            link:                  getCell(row, idx, ['Link']),
            linklabel:             getCell(row, idx, ['Linklabel','Link Label']),
            'rebrandy-link':       getCell(row, idx, ['Link2','rebrandy-link']),
            linklabel2:            getCell(row, idx, ['Linklabel2','Link Label 2']),
            featured,

            // multi-reference field assignment:
            [TAG_FIELD_API]: tagIds
          }
        };

        const created = await createItem(WEBFLOW_COLLECTION_ID, payload);
        createdIds.push(created.id);
        log(`✔ Row ${index+1}: ${slug}`);

      } catch (err) {
        console.error('Create failed (row', index+1, '):', err);
        log(`✖ Row ${index+1} failed: ${err.message || err}`);
      }
    }, index * POST_DELAY_MS);
  });

  // Optional publish after all timeouts finish
  if (AUTO_PUBLISH) {
    const totalDelay = body.length * POST_DELAY_MS + 500;
    setTimeout(async () => {
      try {
        // You need your Site ID to publish. If you know it, set SITE_ID here:
        const SITE_ID = ''; // <-- optional; fill to enable publish
        if (!SITE_ID) { log('Skipped publish (SITE_ID not set).'); return; }
        const publishRes = await publishItems(SITE_ID, WEBFLOW_COLLECTION_ID, createdIds);
        log('Published new items.');
        console.log('Publish response', publishRes);
      } catch (e) {
        console.error('Publish failed', e);
        log('Publish failed: ' + (e.message || e));
      }
    }, totalDelay);
  }
}

function handleFile(file){
  clearLog();
  if (!/\.csv$/i.test(file.name)) { log('Please select a .csv file.'); return; }
  const reader = new FileReader();
  reader.onload = () => { processCSV(reader.result).catch(err => { console.error(err); log(err.message || err); }); };
  reader.onerror = () => log('Failed to read file.');
  reader.readAsText(file, 'utf-8');
}

// Drag & drop + button
drop.addEventListener('dragover', e => { e.preventDefault(); drop.style.background='#fafafa'; });
drop.addEventListener('dragleave', () => { drop.style.background=''; });
drop.addEventListener('drop', e => {
  e.preventDefault(); drop.style.background='';
  const f = e.dataTransfer.files && e.dataTransfer.files[0];
  if (f) handleFile(f);
});
selectBtn.addEventListener('click', ()=> fileInput.click());
fileInput.addEventListener('change', e => {
  const f = e.target.files && e.target.files[0];
  if (f) handleFile(f);
});
