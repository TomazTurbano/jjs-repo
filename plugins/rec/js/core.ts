// Lógica pura do /rec (sem dependências do app) — facilita testar.

export const GUILD_ID = '1005617157213798550'
export const TEMP_EXILE_CHANNEL = '1006188882523586641'
export const PERM_EXILE_CHANNEL = '1006189047703670804'
export const REVOKE_CHANNEL = '1015956827319582740'
export const MIN_SCORE = 5
export const HISTORY = 800
export const RT_EMOJI = '<:RT:1259607419357761597>'

// Ordem da hierarquia, só para achar o cargo do instrutor.
export const RANK_TAGS = [
    'IN', 'CB-T', 'TSGT-T', 'SSGT-T', 'PSGT-T', 'ST-T', 'CAD-T', 'TEN-T', 'ACN-T', 'CAP-T', 'MAJ-T',
    'TEN-COL-T', 'COL-T', 'GEN-C', 'GEN-S', 'GEN-RT', 'SCMD-T', 'CMD-T',
]
export const rankIndex = (tag: string) => RANK_TAGS.indexOf(tag.toUpperCase())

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
    aux: string | null
    obs: string | null
    participants: Participant[]
}

const PART = /\[([A-Za-z]+(?:-[A-Za-z]+)*)\]\s+([^\s\[\]]+)\s+(\d+(?:[.,]\d+)?)(?=\s|$)/g
const NONE = new Set(['', 'nao', 'n', 'no', 'na', 'n/a', 'nada', 'nenhum', 'nenhuma', '-'])
const stripQuotes = (s: string) => s.trim().replace(/^["“”']+|["“”']+$/g, '').trim()

export function parseCommand(text: string): Cmd | { error: string } {
    const body = text.replace(/^\s*\/rec\b/i, '').trim()
    const all = [...body.matchAll(PART)]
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
        return { error: 'Não encontrei participantes. Uso: `/rec aux:nome obs:texto [CI] nick 7`' }
    }
    const head = body.slice(0, parts[0].index!)
    const participants: Participant[] = parts.map(m => ({
        tag: m[1].toUpperCase(),
        nick: m[2],
        score: Number.parseFloat(m[3].replace(',', '.')),
    }))

    const vals: Record<string, string> = {}
    const keys = [...head.matchAll(/(^|\s)(aux|obs):/gi)]
    keys.forEach((k, i) => {
        const start = k.index! + k[0].length
        const end = i + 1 < keys.length ? keys[i + 1].index! : head.length
        vals[k[2].toLowerCase()] = head.slice(start, end).trim()
    })
    const aux = vals.aux === undefined ? null : stripQuotes(vals.aux)
    const obs = vals.obs === undefined ? null : stripQuotes(vals.obs)
    return {
        aux: aux === null || NONE.has(norm(aux)) ? null : aux,
        obs: obs === null || NONE.has(norm(obs)) ? null : obs,
        participants,
    }
}

/** obs envolvendo "gramática" vira "reprovado por gramática." */
export function grammarObs(obs: string | null): boolean {
    return obs !== null && norm(obs).includes('gramatic')
}

// ───────────────────────── datas (Brasília = UTC-3) ─────────────────────────

const BR = 3 * 3_600_000
const DAY = 86_400_000
const p2 = (n: number) => String(n).padStart(2, '0')
export const fmtDate = (ms: number) => {
    const d = new Date(ms - BR)
    return `${p2(d.getUTCDate())}/${p2(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`
}
export const fmtTime = (ms: number) => {
    const d = new Date(ms - BR)
    return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`
}
export const fmtFull = (ms: number) => `${fmtDate(ms)} às ${fmtTime(ms)}`

// ───────────────────────── exílio / revogações ─────────────────────────

export interface Msg {
    content: string
    timestamp: number // ms
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const wordRe = (nick: string) => new RegExp(`(?<![\\w])${esc(nick)}(?![\\w])`, 'i')

function reportDate(content: string): number | null {
    const m = content.match(/Data e hora:?[*\s]*(\d{1,2})\/(\d{1,2})\/(\d{4})\s*(?:às|as|a|-|,)?\s*(\d{1,2})[:h](\d{2})/i)
    if (!m) return null
    return Date.UTC(+m[3], +m[2] - 1, +m[1], +m[4] + 3, +m[5])
}

/** Mensagem mais recente (lista vem da mais nova p/ mais antiga) que cita o nick. */
export function latestMention(messages: Msg[], nick: string): Msg | null {
    const re = wordRe(nick)
    return messages.find(m => re.test(m.content)) ?? null
}

const startOf = (m: Msg) => reportDate(m.content) ?? m.timestamp

const UNIT: Record<string, number> = {
    minuto: 60_000, hora: 3_600_000, dia: DAY, semana: 7 * DAY, mes: 30 * DAY, mês: 30 * DAY, meses: 30 * DAY,
}
const unitMs = (u: string) => {
    const k = norm(u).replace(/s$/, '')
    if (k === 'd') return DAY
    if (k === 'h') return 3_600_000
    if (k === 'meses' || k === 'mese') return 30 * DAY
    return UNIT[k] ?? UNIT[u.toLowerCase()] ?? null
}

/** Fim do exílio: data explícita ("até 02/12/2026 às 21:51") ou início + duração ("3 dias"). */
export function exileEnd(m: Msg): number | null {
    const start = startOf(m)
    const until = m.content.match(
        /(?:at[eé]|termina(?:r[aá])?(?:\s+em)?|expira(?:\s+em)?|fim)[:*\s]*(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?:\s*(?:às|as|a|-|,)?\s*(\d{1,2})[:h](\d{2}))?/i,
    )
    if (until) {
        const y0 = new Date(start - BR).getUTCFullYear()
        const y = until[3] ? (until[3].length === 2 ? 2000 + +until[3] : +until[3]) : y0
        const h = until[4] ? +until[4] : 23
        const mi = until[5] ? +until[5] : 59
        return Date.UTC(y, +until[2] - 1, +until[1], h + 3, mi)
    }
    // prefere linhas que falem de tempo/duração
    const lines = m.content.split('\n')
    const pref = lines.filter(l => /(tempo|dura[çc][aã]o|prazo|per[ií]odo|pena)/i.test(l))
    const re = /(\d+)\s*(minutos?|horas?|dias?|semanas?|meses|m[eê]s)\b|(\d+)(d|h)\b/i
    for (const pool of [pref, lines]) {
        for (const l of pool) {
            const d = l.match(re)
            if (!d) continue
            const n = +(d[1] ?? d[3])
            const u = unitMs(d[2] ?? d[4])
            if (u) return start + n * u
        }
    }
    return null
}

/** Revogação do tipo "exílio" com o nick, POSTERIOR ao início do exílio → exílio encerrado. */
export function liftedByRevocation(revs: Msg[], nick: string, after: number): Msg | null {
    const re = wordRe(nick)
    for (const m of revs) {
        if (m.timestamp <= after) continue
        const ind = m.content.match(/Indiv[ií]duo[:*\s]*([^\n]*)/i)?.[1] ?? ''
        const tipo = m.content.match(/Tipo da revoga[çc][aã]o[:*\s]*([^\n]*)/i)?.[1] ?? ''
        if (re.test(ind) && /ex[ií]li/i.test(tipo)) return m
    }
    return null
}

export interface ExileResult {
    reasons: string[] // motivos de reprovação
    notes: string[] // avisos só para o oficial (não vão no relatório)
}

export function exileCheck(nick: string, temp: Msg[], perm: Msg[], revs: Msg[], now: number): ExileResult {
    const reasons: string[] = []
    const notes: string[] = []

    const pm = latestMention(perm, nick)
    if (pm) {
        const lift = liftedByRevocation(revs, nick, startOf(pm))
        if (lift) notes.push(`${nick}: tinha exílio permanente, mas há revogação de exílio posterior (${fmtFull(lift.timestamp)}) — seguiu adiante.`)
        else reasons.push(`exilado permanentemente (desde ${fmtDate(startOf(pm))})`)
    }

    const tm = latestMention(temp, nick)
    if (tm) {
        const start = startOf(tm)
        const lift = liftedByRevocation(revs, nick, start)
        const end = exileEnd(tm)
        if (lift) {
            notes.push(`${nick}: tinha exílio temporário, mas há revogação de exílio posterior (${fmtFull(lift.timestamp)}) — seguiu adiante.`)
        } else if (end === null) {
            notes.push(`${nick}: achei exílio temporário (${fmtFull(start)}), mas não consegui ler o tempo — NÃO reprovei, confira manualmente.`)
        } else if (now < end) {
            reasons.push(`exilado temporariamente (até ${fmtFull(end)})`)
        } else {
            notes.push(`${nick}: exílio temporário já cumprido (terminou ${fmtFull(end)}) — seguiu adiante.`)
        }
    }
    return { reasons, notes }
}

// ───────────────────────── relatório ─────────────────────────

export interface Row {
    p: Participant
    approved: boolean
}

export interface ReportCtx {
    officerId: string
    aux: string | null
    instructor: string | null
    rows: Row[]
    obs: string // texto final das observações ("n/a." se vazio)
    now: number
}

const lines = (items: string[]) => items.map((s, i) => `${s}${i === items.length - 1 ? '.' : ';'}`)

export function buildReport(c: ReportCtx): string {
    const SEP = '> ─────────────────────────────'
    const q = (s: string) => `> ${s}`
    const approved = c.rows.filter(r => r.approved)
    return [
        q(`**⌠ RELATÓRIO DE ALISTAMENTO ${RT_EMOJI} ⌡**`),
        SEP,
        q(`**•** *Responsável:* <@${c.officerId}> `),
        q(`**•** *Patente do instrutor:* ${c.instructor ? `${c.instructor}.` : 'n/a.'}`),
        q(`**•** *Auxiliares:* ${c.aux ?? 'n/a.'}`),
        SEP,
        q('**•** *Participantes e pontuações:*'),
        ...lines(c.rows.map(r => `[${r.p.tag}] ${r.p.nick} - ${r.p.score}`)).map(q),
        q('**•** *Aprovados:*'),
        ...(approved.length ? lines(approved.map(r => `[${r.p.tag}] ${r.p.nick}`)) : ['Ninguém.']).map(q),
        q(`**•** *Observações:* ${c.obs}`),
        SEP,
        q(`**•** *Data e hora:* ${fmtFull(c.now)}.`),
        q('**•** *Comprovações:* anexada.'),
        SEP,
    ].join('\n')
      }
