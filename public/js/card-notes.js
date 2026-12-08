const TEXT_MAX = 280;
const CACHE_MS = 60000;

/** Convert a card name to a URL-safe slug. */
export function cardSlug(name) {
  return String(name)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
}

/** Human-readable relative time string. */
export function timeAgo(ms, nowMs = Date.now()) {
  const s = Math.floor((nowMs - ms) / 1000);
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.floor(h / 24)} d ago`;
}

export class CardNotes {
  /** Create a CardNotes controller bound to el. */
  constructor({ el, request, toast }) {
    this.el = el;
    this.request = request;
    this.toast = toast;
    this.cache = new Map();
    this.slug = null;
    this.name = '';

    this._onClick = (e) => this._handleClick(e);
    this._onInput = (e) => this._handleInput(e);
    this._onSubmit = (e) => this._handleSubmit(e);
    el.addEventListener('click', this._onClick);
    el.addEventListener('input', this._onInput);
    el.addEventListener('submit', this._onSubmit);
  }

  /** Load and display notes for a card. */
  async show(card) {
    this.slug = cardSlug(card.name);
    this.name = card.name;
    this._buildFrame();
    await this._loadNotes();
  }

  /** Build the static frame inside el. */
  _buildFrame() {
    const el = this.el;
    el.textContent = '';

    const head = document.createElement('div');
    head.className = 'notes-head';
    const strong = document.createElement('strong');
    strong.textContent = 'Community notes';
    const count = document.createElement('span');
    count.id = 'notes-count';
    count.className = 'tag is-small is-dark';
    count.textContent = '0';
    head.append(strong, count);

    const list = document.createElement('ul');
    list.id = 'notes-list';
    list.className = 'notes-list';
    const loading = document.createElement('li');
    loading.className = 'pt-muted is-size-7';
    loading.textContent = 'Loading\u2026';
    list.append(loading);

    const form = document.createElement('form');
    form.id = 'notes-form';
    form.className = 'notes-form';

    const textarea = document.createElement('textarea');
    textarea.id = 'notes-input';
    textarea.className = 'textarea is-small';
    textarea.rows = 2;
    textarea.maxLength = TEXT_MAX;
    textarea.placeholder = 'Add a tip or ruling note for everyone\u2026';
    textarea.setAttribute('aria-label', 'Add a note about this card');

    const row = document.createElement('div');
    row.className = 'notes-form-row';
    const left = document.createElement('span');
    left.id = 'notes-left';
    left.className = 'pt-muted is-size-7';
    left.textContent = String(TEXT_MAX);
    const btn = document.createElement('button');
    btn.id = 'notes-add';
    btn.type = 'submit';
    btn.className = 'button is-small btn-grad';
    btn.disabled = true;
    btn.textContent = 'Add note';
    row.append(left, btn);

    form.append(textarea, row);
    el.append(head, list, form);
  }

  /** Fetch notes (with cache) and render. */
  async _loadNotes() {
    const slug = this.slug;
    const cached = this.cache.get(slug);
    if (cached && Date.now() - cached.t < CACHE_MS) {
      if (this.slug === slug) this._renderList(cached.notes, cached.disabled);
      return;
    }
    try {
      const data = await this.request('GET', slug, null);
      const notes = Array.isArray(data.notes) ? data.notes : [];
      const disabled = data.disabled === true;
      this.cache.set(slug, { t: Date.now(), notes, disabled });
      if (this.slug === slug) this._renderList(notes, disabled);
    } catch {
      if (this.slug === slug) {
        const list = this.el.querySelector('#notes-list');
        if (list) {
          list.textContent = '';
          const li = document.createElement('li');
          li.className = 'pt-muted is-size-7';
          li.textContent = 'Could not load notes.';
          list.append(li);
        }
      }
    }
  }

  /** Render the notes list and update count / form visibility. */
  _renderList(notes, disabled) {
    const list = this.el.querySelector('#notes-list');
    const count = this.el.querySelector('#notes-count');
    const form = this.el.querySelector('#notes-form');
    if (!list || !count || !form) return;

    count.textContent = String(notes.length);
    list.textContent = '';

    if (disabled) {
      form.classList.add('is-hidden');
      const li = document.createElement('li');
      li.className = 'pt-muted is-size-7';
      li.textContent = 'Notes are switched off.';
      list.append(li);
      return;
    }

    form.classList.remove('is-hidden');

    if (notes.length === 0) {
      const li = document.createElement('li');
      li.className = 'notes-empty pt-muted is-size-7';
      li.textContent = 'No notes yet. Be the first.';
      list.append(li);
      return;
    }

    for (const note of notes) list.append(this._buildNote(note));
  }

  /** Build a single <li> for a note. */
  _buildNote(note) {
    const li = document.createElement('li');
    li.className = 'note';
    li.dataset.noteId = String(note.id);

    const meta = document.createElement('div');
    meta.className = 'note-meta';
    const by = document.createElement('span');
    by.className = 'note-by';
    by.textContent = note.by;
    const time = document.createElement('span');
    time.className = 'note-time pt-muted';
    time.textContent = timeAgo(note.at);
    meta.append(by, time);

    if (note.mine) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'note-del';
      del.setAttribute('aria-label', 'Delete my note');
      del.title = 'Delete my note';
      del.textContent = '\u00d7';
      meta.append(del);
    }

    const p = document.createElement('p');
    p.className = 'note-text';
    p.textContent = note.text;

    li.append(meta, p);
    return li;
  }

  /** Handle input events for textarea counter. */
  _handleInput(e) {
    if (e.target.id !== 'notes-input') return;
    const len = e.target.value.length;
    const left = this.el.querySelector('#notes-left');
    const btn = this.el.querySelector('#notes-add');
    if (left) left.textContent = String(TEXT_MAX - len);
    if (btn) btn.disabled = !(e.target.value.trim().length >= 1 && len <= TEXT_MAX);
  }

  /** Handle form submit to post a new note. */
  async _handleSubmit(e) {
    e.preventDefault();
    const textarea = this.el.querySelector('#notes-input');
    const btn = this.el.querySelector('#notes-add');
    if (!textarea || !btn) return;
    const text = textarea.value.trim();
    if (text.length < 1 || text.length > TEXT_MAX) return;

    btn.disabled = true;
    try {
      const data = await this.request('POST', this.slug, { text });
      const entry = this.cache.get(this.slug);
      if (entry) {
        entry.notes.unshift(data.note);
      } else {
        this.cache.set(this.slug, { t: Date.now(), notes: [data.note], disabled: false });
      }
      textarea.value = '';
      const left = this.el.querySelector('#notes-left');
      if (left) left.textContent = String(TEXT_MAX);
      const cached = this.cache.get(this.slug);
      this._renderList(cached.notes, cached.disabled);
    } catch (err) {
      this.toast(err.message);
      btn.disabled = false;
    }
  }

  /** Handle click events for delete buttons. */
  async _handleClick(e) {
    const delBtn = e.target.closest('.note-del');
    if (!delBtn) return;
    const li = delBtn.closest('.note');
    if (!li) return;
    const noteId = li.dataset.noteId;

    try {
      await this.request('DELETE', this.slug, { noteId });
      const entry = this.cache.get(this.slug);
      if (entry) {
        entry.notes = entry.notes.filter((n) => String(n.id) !== noteId);
        this._renderList(entry.notes, entry.disabled);
      }
    } catch (err) {
      this.toast(err.message);
    }
  }
}
