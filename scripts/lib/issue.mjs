// Reads the body of an issue made from an issue form: "### Label\n\nvalue" blocks, "_No response_" for an empty field,
// "- [X] text" for ticked boxes. The labels are those of .github/ISSUE_TEMPLATE/*.yml.
export const FIELDS = {
  link: 'Ссылка на набор', title: 'Название', desc: 'Кому и зачем пригодится', topic: 'Тема', license: 'Лицензия набора', rules: 'Правила',
  set: 'Номер набора', reason: 'Что не так', details: 'Подробнее'
};

export function parseForm(body) {
  const out = {};
  const text = String(body || '').replace(/\r\n/g, '\n');
  const parts = text.split(/^###\s+/m).slice(1);
  for (const part of parts) {
    const nl = part.indexOf('\n');
    const label = (nl < 0 ? part : part.slice(0, nl)).trim();
    let value = (nl < 0 ? '' : part.slice(nl + 1)).trim();
    if (value === '_No response_') value = '';
    const key = Object.keys(FIELDS).find(k => FIELDS[k] === label);
    if (!key) continue;
    if (key === 'rules') {
      const boxes = [...value.matchAll(/^- \[([ xX])\]\s*(.*)$/gm)];
      out.rules = { ticked: boxes.filter(b => b[1] !== ' ').length, total: boxes.length };
    } else out[key] = key === 'link' ? linkOf(value) : value;
  }
  return out;
}

// The link as pasted: people and some tools wrap it in `code` or <angle brackets> or add words around it
export const linkOf = v => { const m = String(v || '').match(/https?:\/\/[^\s`<>"']+/); return m ? m[0] : String(v || '').trim(); };

// The licence chosen in the form → its short name
export const licenseOf = v => (/^CC0/i.test(v || '') ? 'CC0-1.0' : /^CC BY/i.test(v || '') ? 'CC-BY-4.0' : null);
