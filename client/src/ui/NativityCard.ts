import { NATIVITY_CARDS, type NativityCardId, type NativityCardText } from '../../../shared/nativity';
import { api, ApiError } from '../net/api';
import { button, el, Modal } from './dom';

/**
 * 성탄 이야기 scripture card: tapping a scene of the nativity story (or E beside
 * it) opens the passage, from the server's Bible text (/api/nativity/scene),
 * with its reference and 개역한글판. Read only: no quests, no points.
 */
export class NativityCard {
  private readonly modal = new Modal('nativity-overlay', '성탄 이야기');
  private readonly cache = new Map<NativityCardId, NativityCardText>();
  /** What the card shows now (tests). */
  shown: NativityCardText | null = null;

  get isOpen(): boolean {
    return this.modal.isOpen;
  }

  async open(id: NativityCardId) {
    let card = this.cache.get(id);
    if (!card) {
      try {
        card = await api<NativityCardText>('GET', `/api/nativity/scene?id=${encodeURIComponent(id)}`);
        this.cache.set(id, card);
      } catch (err) {
        throw err instanceof ApiError ? err : new ApiError(0, 'error', '말씀을 불러오지 못했어요.');
      }
    }
    this.render(card);
    if (!this.modal.isOpen) this.modal.open(() => (this.shown = null));
  }

  private render(c: NativityCardText) {
    this.shown = c;
    const sheet = this.modal.sheet;
    sheet.className = 'sheet lantern-card nativity-card';
    sheet.replaceChildren();
    const top = el('header', 'book-top');
    const title = el('div', 'lantern-title');
    title.append(el('strong', 'nativity-title', `${c.emoji ?? NATIVITY_CARDS[c.id].emoji} ${c.title}`), el('span', 'pill', '성탄 이야기'));
    top.append(title, button('닫기', 'ghost', () => this.modal.close()));
    sheet.append(top);

    const paper = el('article', 'book-page');
    for (const v of c.verses) {
      const q = el('blockquote', 'book-verse', v.text);
      q.dataset.ref = v.ref;
      paper.append(q);
    }
    const ref = el('p', 'book-ref');
    ref.append(el('strong', '', c.verses.map((v) => v.ref).join(' · ')), el('span', 'word-translation', c.translation || '개역한글판'));
    paper.append(ref);
    if (c.passage && c.verses.length && c.passage !== c.verses[0].ref) paper.append(el('p', 'nativity-passage', `함께 읽기: ${c.passage}`));
    sheet.append(paper);
  }

  close() {
    this.modal.close();
  }
}
