import fs from 'node:fs';
import path from 'node:path';

export interface CardEntry {
  code: string;
  name: string;
  real_name?: string;
  subname?: string;
  type_code?: string;
  type_name?: string;
  subtype_code?: string;
  restrictions?: { investigator?: Record<string, string> };
  faction_code?: string;
  faction_name?: string;
  cost?: number | null;
  text?: string;
  real_text?: string;
  back_name?: string;
  back_text?: string;
  real_back_text?: string;
  traits?: string;
  real_traits?: string;
  skill_willpower?: number;
  skill_intellect?: number;
  skill_combat?: number;
  skill_agility?: number;
  skill_wild?: number;
  health?: number | null;
  health_per_investigator?: boolean;
  sanity?: number | null;
  shroud?: number | null;
  clues?: number | null;
  clues_fixed?: boolean;
  doom?: number | null;
  enemy_fight?: number | null;
  enemy_evade?: number | null;
  enemy_damage?: number | null;
  enemy_horror?: number | null;
  victory?: number | null;
  xp?: number | null;
}

export type ZhCardEntry = CardEntry;

type LocaleTree = Record<string, unknown>;

const ICON_MAP_EN: Record<string, string> = {
  '[action]': '[Action]',
  '[fast]': '[Fast]',
  '[free]': '[Fast]',
  '[reaction]': '[Reaction]',
  '[willpower]': '[Willpower]',
  '[intellect]': '[Intellect]',
  '[combat]': '[Combat]',
  '[agility]': '[Agility]',
  '[wild]': '[Wild]',
  '[skull]': '[Skull]',
  '[cultist]': '[Cultist]',
  '[tablet]': '[Tablet]',
  '[elder_thing]': '[ElderThing]',
  '[elder_sign]': '[ElderSign]',
  '[auto_fail]': '[AutoFail]',
  '[bless]': '[Bless]',
  '[curse]': '[Curse]',
  '[frost]': '[Frost]',
  '[per_investigator]': '[PerInvestigator]',
  '{action}': '[Action]',
  '{fast}': '[Fast]',
  '{free}': '[Fast]',
  '{reaction}': '[Reaction]',
  '{willpower}': '[Willpower]',
  '{intellect}': '[Intellect]',
  '{combat}': '[Combat]',
  '{agility}': '[Agility]',
  '{wild}': '[Wild]',
  '{skull}': '[Skull]',
  '{cultist}': '[Cultist]',
  '{tablet}': '[Tablet]',
  '{elderThing}': '[ElderThing]',
  '{elderSign}': '[ElderSign]',
  '{autoFail}': '[AutoFail]',
  '{bless}': '[Bless]',
  '{curse}': '[Curse]',
  '{frost}': '[Frost]',
};

const ICON_MAP_ZH: Record<string, string> = {
  '[action]': '[行动]',
  '[fast]': '[快速]',
  '[free]': '[快速]',
  '[reaction]': '[反应]',
  '[willpower]': '[意志]',
  '[intellect]': '[知识]',
  '[combat]': '[战斗]',
  '[agility]': '[敏捷]',
  '[wild]': '[任意]',
  '[skull]': '[骷髅]',
  '[cultist]': '[异教徒]',
  '[tablet]': '[石碑]',
  '[elder_thing]': '[古神]',
  '[elder_sign]': '[旧印]',
  '[auto_fail]': '[触手/自动失败]',
  '[bless]': '[祝福]',
  '[curse]': '[诅咒]',
  '[frost]': '[霜冻]',
  '[per_investigator]': '[每位调查员]',
  '{action}': '[行动]',
  '{fast}': '[快速]',
  '{free}': '[快速]',
  '{reaction}': '[反应]',
  '{willpower}': '[意志]',
  '{intellect}': '[知识]',
  '{combat}': '[战斗]',
  '{agility}': '[敏捷]',
  '{wild}': '[任意]',
  '{skull}': '[骷髅]',
  '{cultist}': '[异教徒]',
  '{tablet}': '[石碑]',
  '{elderThing}': '[古神]',
  '{elderSign}': '[旧印]',
  '{autoFail}': '[触手/自动失败]',
  '{bless}': '[祝福]',
  '{curse}': '[诅咒]',
  '{frost}': '[霜冻]',
};

export function normalizeCardCode(code: string | null | undefined): string {
  if (!code) return '';
  return code.replace(/^c/, '');
}

export function cleanCardText(raw: string | null | undefined, lang: 'en' | 'zh' = 'en'): string {
  if (!raw) return '';
  let text = raw
    .replace(/<[^>]+>/g, '')
    .replace(/\{'\{'\}/g, '{')
    .replace(/\{'\}'\}/g, '}')
    .replace(/\s*\n\s*/g, ' / ')
    .trim();
  const map = lang === 'zh' ? ICON_MAP_ZH : ICON_MAP_EN;
  for (const [token, rep] of Object.entries(map)) {
    if (text.includes(token)) {
      text = text.split(token).join(rep);
    }
  }
  return text;
}

export class CardDb {
  private cardsEn = new Map<string, CardEntry>();
  private cardsZh = new Map<string, CardEntry>();
  private localesEn: LocaleTree = {};
  private localesZh: LocaleTree = {};

  constructor(opts?: {
    cardsEnPath?: string;
    localesEnDir?: string;
    cardsZhPath?: string;
    localesZhDir?: string;
  }) {
    if (opts?.cardsEnPath && fs.existsSync(opts.cardsEnPath)) {
      this.loadCardsFile(opts.cardsEnPath, this.cardsEn);
    }
    if (opts?.cardsZhPath && fs.existsSync(opts.cardsZhPath)) {
      this.loadCardsFile(opts.cardsZhPath, this.cardsZh);
    }
    if (opts?.localesEnDir && fs.existsSync(opts.localesEnDir)) {
      this.loadLocalesDir(opts.localesEnDir, this.localesEn);
    }
    if (opts?.localesZhDir && fs.existsSync(opts.localesZhDir)) {
      this.loadLocalesDir(opts.localesZhDir, this.localesZh);
    }
  }

  static fromInMemory(
    cardsEn: CardEntry[],
    cardsZh: CardEntry[] = [],
    localesEn: LocaleTree = {},
    localesZh: LocaleTree = {},
  ): CardDb {
    const db = new CardDb();
    for (const c of cardsEn) db.cardsEn.set(normalizeCardCode(c.code), c);
    for (const c of cardsZh) db.cardsZh.set(normalizeCardCode(c.code), c);
    db.localesEn = localesEn;
    db.localesZh = localesZh;
    return db;
  }

  private loadCardsFile(filePath: string, target: Map<string, CardEntry>): void {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as CardEntry[];
    for (const card of parsed) {
      if (!card || !card.code) continue;
      target.set(normalizeCardCode(card.code), card);
    }
  }

  private loadLocalesDir(dirPath: string, target: LocaleTree): void {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isFile() && entry.name.endsWith('.json')) {
        const stem = entry.name.slice(0, -5);
        try {
          const content = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as LocaleTree;
          if (stem === 'base') {
            this.deepMerge(target, content);
          } else {
            const existing = (target[stem] as LocaleTree) || {};
            this.deepMerge(existing, content);
            target[stem] = existing;
          }
        } catch {
          // Ignore non-standard JSON
        }
      } else if (entry.isDirectory()) {
        const subTree: LocaleTree = {};
        this.loadSubLocaleDir(fullPath, subTree);
        const existing = (target[entry.name] as LocaleTree) || {};
        this.deepMerge(existing, subTree);
        target[entry.name] = existing;
      }
    }
  }

  private loadSubLocaleDir(dirPath: string, target: LocaleTree): void {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isFile() && entry.name.endsWith('.json')) {
        const stem = entry.name.slice(0, -5);
        try {
          const content = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as LocaleTree;
          if (stem === 'base') {
            this.deepMerge(target, content);
          } else {
            const existing = (target[stem] as LocaleTree) || {};
            this.deepMerge(existing, content);
            target[stem] = existing;
          }
        } catch {
          // Ignore malformed locale file
        }
      } else if (entry.isDirectory()) {
        const child: LocaleTree = {};
        this.loadSubLocaleDir(fullPath, child);
        target[entry.name] = child;
      }
    }
  }

  private deepMerge(target: LocaleTree, src: LocaleTree): void {
    for (const [k, v] of Object.entries(src)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const prev = target[k];
        if (prev && typeof prev === 'object' && !Array.isArray(prev)) {
          this.deepMerge(prev as LocaleTree, v as LocaleTree);
        } else {
          target[k] = { ...(v as LocaleTree) };
        }
      } else {
        target[k] = v;
      }
    }
  }

  get sizeEn(): number {
    return this.cardsEn.size;
  }

  get sizeZh(): number {
    return this.cardsZh.size;
  }

  get size(): number {
    return Math.max(this.cardsEn.size, this.cardsZh.size);
  }

  getCardEn(cardCode: string | null | undefined): CardEntry | undefined {
    const norm = normalizeCardCode(cardCode);
    if (!norm) return undefined;
    return this.cardsEn.get(norm) ?? this.cardsEn.get(norm.replace(/b$/, '')) ?? this.cardsZh.get(norm);
  }

  getCardZh(cardCode: string | null | undefined): CardEntry | undefined {
    const norm = normalizeCardCode(cardCode);
    if (!norm) return undefined;
    return this.cardsZh.get(norm) ?? this.cardsZh.get(norm.replace(/b$/, '')) ?? this.cardsEn.get(norm);
  }

  getCard(cardCode: string | null | undefined): CardEntry | undefined {
    return this.getCardEn(cardCode);
  }

  getCardNameEn(cardCode: string | null | undefined, fallback?: string): string {
    const en = this.getCardEn(cardCode);
    if (en?.real_name || en?.name) return en.real_name || en.name;
    const zh = this.getCardZh(cardCode);
    if (zh?.real_name) return zh.real_name;
    return fallback || normalizeCardCode(cardCode) || 'Unknown Card';
  }

  getCardNameZh(cardCode: string | null | undefined, fallback?: string): string {
    const zh = this.getCardZh(cardCode);
    if (zh?.name) return zh.name;
    return this.getCardNameEn(cardCode, fallback);
  }

  getCardName(cardCode: string | null | undefined, fallback?: string): string {
    return this.getCardNameZh(cardCode, fallback);
  }

  /** Lightweight bilingual label, e.g. "Flashlight (手电筒)" */
  getBilingualName(cardCode: string | null | undefined, fallback?: string): string {
    const en = this.getCardNameEn(cardCode, fallback);
    const zh = this.getCardNameZh(cardCode, fallback);
    if (!zh || zh === en) return en;
    return `${en} (${zh})`;
  }

  getCardTextEn(cardCode: string | null | undefined, back = false): string {
    const card = this.getCardEn(cardCode);
    if (!card) return '';
    const raw = back
      ? card.real_back_text || card.back_text
      : card.real_text || card.text;
    return cleanCardText(raw, 'en');
  }

  getCardTextZh(cardCode: string | null | undefined, back = false): string {
    const card = this.getCardZh(cardCode);
    if (!card) return this.getCardTextEn(cardCode, back);
    const raw = back
      ? card.back_text || card.real_back_text
      : card.text || card.real_text;
    return cleanCardText(raw, 'zh');
  }

  getCardIconsEn(cardCode: string | null | undefined): string {
    const card = this.getCardEn(cardCode);
    if (!card) return '';
    const parts: string[] = [];
    if (card.skill_willpower) parts.push(`Will+${card.skill_willpower}`);
    if (card.skill_intellect) parts.push(`Int+${card.skill_intellect}`);
    if (card.skill_combat) parts.push(`Com+${card.skill_combat}`);
    if (card.skill_agility) parts.push(`Agi+${card.skill_agility}`);
    if (card.skill_wild) parts.push(`Wild+${card.skill_wild}`);
    return parts.join(',');
  }

  getCardIconsZh(cardCode: string | null | undefined): string {
    const card = this.getCardEn(cardCode);
    if (!card) return '';
    const parts: string[] = [];
    if (card.skill_willpower) parts.push(`意志+${card.skill_willpower}`);
    if (card.skill_intellect) parts.push(`知识+${card.skill_intellect}`);
    if (card.skill_combat) parts.push(`战斗+${card.skill_combat}`);
    if (card.skill_agility) parts.push(`敏捷+${card.skill_agility}`);
    if (card.skill_wild) parts.push(`任意+${card.skill_wild}`);
    return parts.join(',');
  }

  lookupLocale(key: string, lang: 'en' | 'zh' = 'en'): string | null {
    const tree = lang === 'zh' ? this.localesZh : this.localesEn;
    const found = this.lookupInTree(tree, key);
    if (found) return found;
    // Fallback to the other language if missing
    const other = lang === 'zh' ? this.localesEn : this.localesZh;
    return this.lookupInTree(other, key);
  }

  private lookupInTree(tree: LocaleTree, key: string): string | null {
    const parts = key.split('.');
    let curr: unknown = tree;
    for (const part of parts) {
      if (curr && typeof curr === 'object' && !Array.isArray(curr) && part in curr) {
        curr = (curr as LocaleTree)[part];
      } else {
        curr = null;
        break;
      }
    }
    if (typeof curr === 'string') return curr;
    if (curr && typeof curr === 'object' && !Array.isArray(curr) && typeof (curr as LocaleTree).title === 'string') {
      return (curr as LocaleTree).title as string;
    }
    if (!key.includes('.')) {
      return this.lookupInTree(tree, `label.${key}`);
    }
    return null;
  }

  translateI18nEn(raw: string | null | undefined): string {
    return this.translateI18n(raw, 'en');
  }

  translateI18nZh(raw: string | null | undefined): string {
    return this.translateI18n(raw, 'zh');
  }

  translateI18n(raw: string | null | undefined, lang: 'en' | 'zh' = 'en'): string {
    if (!raw) return '';
    const trimmed = raw.trim();
    if (!trimmed) return '';

    if (trimmed.startsWith('$')) {
      const resolved = this.resolveSingleToken(trimmed, lang);
      if (resolved) return cleanCardText(resolved, lang);
    }

    if (trimmed.includes('$')) {
      const replaced = trimmed.replace(
        /\$[A-Za-z0-9_.]+(?:\s+[A-Za-z0-9_]+=[is]:(?:"(?:[^"\\]|\\.)*"|\S+))*/g,
        (match) => this.resolveSingleToken(match, lang) ?? match,
      );
      return cleanCardText(replaced, lang);
    }

    return cleanCardText(trimmed, lang);
  }

  private resolveSingleToken(token: string, lang: 'en' | 'zh'): string | null {
    const withoutDollar = token.startsWith('$') ? token.slice(1).trim() : token.trim();
    const spaceIdx = withoutDollar.indexOf(' ');
    const key = spaceIdx === -1 ? withoutDollar : withoutDollar.slice(0, spaceIdx);
    const paramStr = spaceIdx === -1 ? '' : withoutDollar.slice(spaceIdx + 1).trim();

    const params: Record<string, string | number> = {};
    if (paramStr) {
      const paramRegex = /([A-Za-z0-9_]+)=([is]):("(?:[^"\\]|\\.)*"|\S+)/g;
      let m: RegExpExecArray | null;
      while ((m = paramRegex.exec(paramStr)) !== null) {
        const [, pName, pType, pRaw] = m;
        if (pType === 'i') {
          params[pName] = parseInt(pRaw, 10);
        } else {
          params[pName] = pRaw.replace(/^"(.*)"$/, '$1').replace(/\\"/g, '"');
        }
      }
      const nameFn = lang === 'zh' ? this.getCardNameZh.bind(this) : this.getCardNameEn.bind(this);
      if (typeof params.__name === 'string') {
        params.name = nameFn(params.__name, String(params.name ?? params.__name));
      }
      if (typeof params.__iname === 'string') {
        params.iname = nameFn(params.__iname, String(params.iname ?? params.__iname));
      }
    }

    const template = this.lookupLocale(key, lang);
    if (!template) return null;

    let chosen = template;
    if (template.includes(' | ')) {
      const forms = template.split(' | ');
      const count = typeof params.count === 'number' ? params.count : 1;
      chosen = count === 1 ? forms[0] : (forms[1] ?? forms[0]);
    }

    return chosen.replace(/\{([A-Za-z0-9_]+)\}/g, (_, name: string) => {
      if (name in params) return String(params[name]);
      return `{${name}}`;
    });
  }
}
