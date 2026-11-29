// Lógica pura do /pro (sem dependências do app) — facilita testar.

export const GUILD_ID = '1005617157213798550'
export const PROMO_CHANNEL = '1006188727795728395'
export const REVOKE_CHANNEL = '1015956827319582740'
export const VIP_GAMEPASS = 163049696
export const MIN_SCORE = 5
export const HISTORY = 800
export const ALIST_CHANNEL = '1006188548128526517'
export const ALIST_HISTORY = 3000
export const RT_EMOJI = '<:RT:1259607419357761597>'

export type Cat = 'Praças' | 'Graduados' | 'Oficiais' | 'Generalato' | 'Alto Escalão'

export interface Rank {
    tag: string
    cat: Cat
    train?: 'Praças' | 'AST' | 'Graduados' | 'Oficiais' // tipo de treinamento quando é a patente ANTIGA
    d?: number // dias de CDP
    vd?: number // dias de CDP (VIP)
    a?: number // alistamentos
    va?: number
    t?: number // treinos aplicados
    vt?: number
    s?: number // AST realizadas
    vs?: number
    free?: string // requisito sem dias (Cadete)
}

// Ordem da hierarquia (do menor para o maior)
export const RANKS: Rank[] = [
    { tag: 'IN', cat: 'Praças', train: 'Praças' },
    { tag: 'CB-T', cat: 'Praças', train: 'AST', d: 2, vd: 2 },
    { tag: 'TSGT-T', cat: 'Graduados', train: 'Graduados', d: 3, vd: 1, a: 5, va: 4 },
    { tag: 'SSGT-T', cat: 'Graduados', train: 'Graduados', d: 4, vd: 2, a: 7, va: 6 },
    { tag: 'PSGT-T', cat: 'Graduados', train: 'Graduados', d: 5, vd: 3, a: 9, va: 7 },
    { tag: 'ST-T', cat: 'Graduados', train: 'Graduados', d: 6, vd: 4, a: 11, va: 9 },
    {
        tag: 'CAD-T',
        cat: 'Graduados',
        train: 'Graduados',
        free: '5 alistamentos e realização de patrulhamentos e participação de exames do CPCR.',
    },
    { tag: 'TEN-T', cat: 'Oficiais', train: 'Oficiais', d: 9, vd: 7, t: 10, vt: 8, s: 5, vs: 4 },
    { tag: 'ACN-T', cat: 'Oficiais', train: 'Oficiais', d: 10, vd: 8, t: 11, vt: 9, s: 5, vs: 4 },
    { tag: 'CAP-T', cat: 'Oficiais', train: 'Oficiais', d: 11, vd: 9, t: 12, vt: 10, s: 5, vs: 4 },
    { tag: 'MAJ-T', cat: 'Oficiais', train: 'Oficiais', d: 12, vd: 10, t: 13, vt: 11, s: 5, vs: 4 },
    { tag: 'TEN-COL-T', cat: 'Oficiais', train: 'Oficiais', d: 13, vd: 11, t: 14, vt: 12, s: 5, vs: 4 },
    { tag: 'COL-T', cat: 'Oficiais', train: 'Oficiais', d: 14, vd: 12, t: 15, vt: 13, s: 5, vs: 4 },
    { tag: 'GEN-C', cat: 'Generalato' },
    { tag: 'GEN-S', cat: 'Generalato' },
    { tag: 'GEN-RT', cat: 'Generalato' },
    { tag: 'SCMD-T', cat: 'Alto Escalão' },
    { tag: 'CMD-T', cat: 'Alto Escalão' },
]

export const rankIndex = (tag: string) => RANKS.findIndex(r => r.tag === tag.toUpperCase())

/** Próxima patente por treinamento; null se a patente não é promovida por este comando. */
export function nextRank(tag: string): string | null {
    const i = rankIndex(tag)
    if (i < 0) return null
    const cur = RANKS[i]
    if (cur.tag === 'COL-T' || cur.cat === 'Generalato' || cur.cat === 'Alto Escalão') return null
    return RANKS[i + 1].tag
}

// ───────────────────────── parsing ─────────────────────────

export const norm = (s: string) =>
    s
        .normalize('NFD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .trim()

export interface Participant {
    tag: string
    nick: string
    score: number
}
export interface Cmd {
    aux: string | null // texto exatamente como digitado
    cdp: boolean
    obs: string | null
    participants: Participant[]
}

const PART = /\[([A-Za-z]+(?:-[A-Za-z]+)*)\]\s+([^\s\[\]]+)\s+(\d+(?:[.,]\d+)?)(?=\s|$)/g
const NONE = new Set(['', 'nao', 'n', 'no', 'na', 'n/a', 'nada', 'nenhum', 'nenhuma', '-'])
const stripQuotes = (s: string) => s.trim().replace(/^["“”']+|["“”']+$/g, '').trim()

export function parseCommand(text: string): Cmd | { error: string } {
    const body = text.replace(/^\s*\/pro\b/i, '').trim()
    const all = [...body.matchAll(PART)]
    // Participantes = sequência contínua de matches no FIM do texto.
    let first = all.length
    for (let i = all.length - 1; i >= 0; i--) {
        const m = all[i]
        const next = all[i + 1]
        const end = m.index! + m[0].length
        if (next && body.slice(end, next.index!).trim() !== '') break
        if (!next && body.slice(end).trim() !== '') break
        first = i
    }
    const parts = all.slice(first)
    if (!parts.length) {
        return {
            error:
                'Não encontrei participantes. Uso: `/pro aux:nome cdp:sim obs:texto [TSGT-T] nick 3 [SSGT-T] nick 7`',
        }
    }
    const head = body.slice(0, parts[0].index!)
    const participants: Participant[] = parts.map(m => ({
        tag: m[1].toUpperCase(),
        nick: m[2],
        score: Number.parseFloat(m[3].replace(',', '.')),
    }))

    const vals: Record<string, string> = {}
    const keys = [...head.matchAll(/(^|\s)(aux|cdp|obs):/gi)]
    keys.forEach((k, i) => {
        const start = k.index! + k[0].length
        const end = i + 1 < keys.length ? keys[i + 1].index! : head.length
        vals[k[2].toLowerCase()] = head.slice(start, end).trim()
    })

    const aux = vals.aux === undefined ? null : stripQuotes(vals.aux)
    const obs = vals.obs === undefined ? null : stripQuotes(vals.obs)
    return {
        aux: aux === null || NONE.has(norm(aux)) ? null : aux,
        cdp: ['sim', 's', 'yes', 'true', '1'].includes(norm(vals.cdp ?? '')),
        obs: obs === null || NONE.has(norm(obs)) ? null : obs,
        participants,
    }
}

// ───────────────────────── canais (promoções / revogações) ─────────────────────────

export interface Msg {
    content: string
    timestamp: number // ms
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function reportDate(content: string): number | null {
    const m = content.match(/Data e hora:?[*\s]*(\d{1,2})\/(\d{1,2})\/(\d{4})\s*(?:às|as|a|-|,)?\s*(\d{1,2})[:h](\d{2})/i)
    if (!m) return null
    // Horário de Brasília = UTC-3
    return Date.UTC(+m[3], +m[2] - 1, +m[1], +m[4] + 3, +m[5])
}

export interface Promo {
    from: string | null
    to: string | null
    date: number
}

const ARROW = '(?:[→➔➜➝➞⟶]|-+>|=+>)'

/** `messages` vem da mais nova para a mais antiga. Acha a última vez que o nick foi APROVADO. */
export function findPromotion(messages: Msg[], nick: string): Promo | null {
    const n = esc(nick)
    const word = new RegExp(`(?<![\\w])${n}(?![\\w])`, 'i')
    const arrow = new RegExp(`\\[([A-Za-z-]+)\\]\\s*${ARROW}\\s*\\[([A-Za-z-]+)\\][^\\n]*?(?<![\\w])${n}(?![\\w])`, 'i')
    for (const msg of messages) {
        const sec = msg.content.match(/Aprovados[:*\s]*([\s\S]*?)(?=Tipo de treinamento|─{3,}|$)/i)
        if (!sec || !word.test(sec[1])) continue
        const a = sec[1].match(arrow)
        return {
            from: a ? a[1].toUpperCase() : null,
            to: a ? a[2].toUpperCase() : null,
            date: reportDate(msg.content) ?? msg.timestamp,
        }
    }
    return null
}

/** Diagnóstico: quantas mensagens citam o nick e um trecho da primeira. */
export function mentionInfo(messages: Msg[], nick: string): string {
    const word = new RegExp(`(?<![\\w])${esc(nick)}(?![\\w])`, 'i')
    const hits = messages.filter(m => word.test(m.content))
    if (!hits.length) return 'nenhuma mensagem cita o nick'
    const c = hits[0].content
    const i = c.search(word)
    return `${hits.length} mensagem(ns) citam o nick; trecho: «${c.slice(Math.max(0, i - 40), i + 60).replace(/\n/g, ' ⏎ ')}»`
}

/** Procura em revogações: "Indivíduo: antigo -> novo" onde novo == nick. Devolve o nick antigo. */
export function findOldNick(messages: Msg[], nick: string): string | null {
    for (const msg of messages) {
        const m = msg.content.match(/Indiv[íi]duo:?[*\s]*([^\s*]+)\s*(?:->|→|➜|=>)\s*([^\s*]+)/i)
        if (!m) continue
        const clean = (s: string) => s.replace(/[.,;:*]+$/g, '')
        if (clean(m[2]).toLowerCase() === nick.toLowerCase()) return clean(m[1])
    }
    return null
}

// ───────────────────────── CDP ─────────────────────────

const DAY = 86_400_000
const dias = (n: number) => `${n} ${n === 1 ? 'dia' : 'dias'}`

export interface CdpStatus {
    inCdp: boolean
    endsAt?: number
    known: boolean // false = não achei data de promoção
}

/** A CDP listada em cada patente é a que quem JÁ está nela precisa cumprir. */
export function cdpStatus(tag: string, vip: boolean, promoDate: number | null, now: number): CdpStatus {
    const r = RANKS[rankIndex(tag)]
    const days = vip && r.vd !== undefined ? r.vd : r.d
    if (days === undefined) return { inCdp: false, known: true } // IN / Cadete: sem dias
    if (promoDate === null) return { inCdp: false, known: false }
    const endsAt = promoDate + days * DAY
    return { inCdp: now < endsAt, endsAt, known: true }
}

function reqText(r: Rank, vip: boolean): string {
    const d = vip ? r.vd! : r.d!
    if (r.t !== undefined) {
        return `${dias(d)} de CDP e ${vip ? r.vt : r.t} treinos aplicados e ${vip ? r.vs : r.s} AST realizadas`
    }
    if (r.a !== undefined) return `${dias(d)} de CDP e ${vip ? r.va : r.a} alistamentos`
    return `${dias(d)} de CDP`
}

// ───────────────────────── datas (Brasília) ─────────────────────────

const BR = 3 * 3_600_000
const p2 = (n: number) => String(n).padStart(2, '0')
export const fmtDate = (ms: number) => {
    const d = new Date(ms - BR)
    return `${p2(d.getUTCDate())}/${p2(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`
}
export const fmtTime = (ms: number) => {
    const d = new Date(ms - BR)
    return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`
}
const fmtFull = (ms: number) => `${fmtDate(ms)} às ${fmtTime(ms)}`

export function novaCdp(tag: string, vip: boolean, start: number): string {
    const r = RANKS[rankIndex(tag)]
    if (r.free) return r.free
    const days = vip ? r.vd! : r.d!
    const end = `_(Acabará dia ${fmtFull(start + days * DAY)}.)_`
    if (r.cat === 'Praças') return `${reqText(r, false)}. ${end}` // praça não tem versão VIP
    return `${reqText(r, false)}. VIP: ${reqText(r, true)}. ${end}`
}

// ───────────────────────── relatório ─────────────────────────

export interface Row {
    p: Participant
    approved: boolean
    inCdp: boolean // só vale p/ score >= MIN_SCORE
    vip: boolean
    newTag?: string
}

export interface ReportCtx {
    officerId: string
    aux: string | null
    instructor: string | null // nome do cargo
    rows: Row[]
    obs: string | null
    now: number
}

const uniq = <T>(a: T[]) => [...new Set(a)]
const lines = (items: string[]) => items.map((s, i) => `${s}${i === items.length - 1 ? '.' : ';'}`)

export function buildReport(c: ReportCtx): string {
    const SEP = '> ──────────────────────────────'
    const q = (s: string) => `> ${s}`
    const approved = c.rows.filter(r => r.approved)

    const parts = lines(
        c.rows.map(r => {
            const mark = r.p.score >= MIN_SCORE && r.inCdp ? ' (CDP)' : ''
            return `[${r.p.tag}] ${r.p.nick} - ${r.p.score}${mark}`
        }),
    )
    const aprov = approved.length
        ? lines(approved.map(r => `[${r.p.tag}] → [${r.newTag}] ${r.p.nick}`))
        : ['Ninguém.']

    const tipo = uniq(c.rows.map(r => RANKS[rankIndex(r.p.tag)].train).filter(Boolean) as string[])
    const antiga = uniq(c.rows.map(r => `[${r.p.tag}]`)).join(', ') + '.' // todos os participantes
    const nova = approved.length ? uniq(approved.map(r => `[${r.newTag}]`)).join(', ') + '.' : 'n/a.'

    const out: string[] = [
        q(`**⌠  RELATÓRIO DE PROMOÇÃO ${RT_EMOJI} ⌡**`),
        SEP,
        q(`**•** *Oficial responsável:* <@${c.officerId}> `),
        q(`**•** *Auxiliares:* ${c.aux ?? 'n/a.'}`),
        q(`**•** *Patente do instrutor:* ${c.instructor ? `${c.instructor}.` : 'n/a.'}`),
        SEP,
        q('**•** *Participantes e pontuações:* '),
        ...parts.map(q),
        q('**•** *Aprovados:*'),
        ...aprov.map(q),
        q(`**•** *Tipo de treinamento:* ${tipo.length ? tipo.join(', ') + '.' : 'n/a.'}`),
        SEP,
        q(`**•** *Antiga patente:* ${antiga}`),
        q(`**•** *Nova patente:* ${nova}`),
    ]
    if (approved.length <= 1) {
        const r = approved[0]
        out.push(q(`**•** *Nova CDP:* ${r ? novaCdp(r.newTag!, r.vip, c.now) : 'n/a.'}`))
    } else {
        out.push(q('**•** *Nova CDP:* '))
        for (const r of approved) out.push(q(`${r.p.nick}${r.vip ? ' (VIP)' : ''}: ${novaCdp(r.newTag!, r.vip, c.now)}`))
    }
    out.push(
        SEP,
        q(`**•** *Observações:* ${c.obs ?? 'n/a.'}`),
        q(`**•** *Data e hora:* ${fmtFull(c.now)}.`),
        q('─────── ▼COMPROVAÇÃO▼ ───────'),
    )
    return out.join('\n')
}

// ───────────────────────── alistamentos (Graduados) ─────────────────────────

/** Cota de alistamentos da patente atual (só Graduados com número; Cadete e demais: null). */
export function alistQuota(tag: string, vip: boolean): number | null {
    const r = RANKS[rankIndex(tag)]
    if (!r || r.cat !== 'Graduados' || r.a === undefined) return null
    return vip && r.va !== undefined ? r.va : r.a
}

/**
 * Conta relatórios de alistamento em que o RESPONSÁVEL é uma das contas Discord
 * (auxiliar não conta; aprovando ou não) desde `since`.
 */
export function countAlistamentos(messages: Msg[], discordIds: string[], since: number): number {
    const ids = new Set(discordIds)
    let n = 0
    for (const m of messages) {
        const mm = m.content.match(/Respons[aá]vel[:*\s]*<@!?(\d+)>/i)
        if (!mm || !ids.has(mm[1])) continue
        if ((reportDate(m.content) ?? m.timestamp) >= since) n++
    }
    return n
}
