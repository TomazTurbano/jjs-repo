import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { instead } from '@valenced/patcher'
import { BLOXLINK_GUILD_ID, BLOXLINK_KEY } from './secrets'
import {
    ALIST_CHANNEL,
    ALIST_HISTORY,
    GUILD_ID,
    HISTORY,
    MIN_SCORE,
    PROMO_CHANNEL,
    RANKS,
    REVOKE_CHANNEL,
    VIP_GAMEPASS,
    alistQuota,
    buildReport,
    cdpStatus,
    countAlistamentos,
    fmtDate,
    fmtTime,
    findOldNick,
    findPromotion,
    mentionInfo,
    nextRank,
    parseCommand,
    rankIndex,
    type Msg,
    type Row,
} from './core'

/**
 * /pro aux:<nome|não> cdp:<sim> obs:<texto> [TSGT-T] nick 3 [SSGT-T] nick 7
 * Intercepta o envio (como o /jjs), NÃO envia a mensagem e mostra o relatório
 * numa mensagem só sua (efêmera), que dá pra copiar e reenviar.
 */

type Any = any

export default plugin({
    start({ cleanup, logger }) {
        const log = (m: string) => logger.log(`[pro] ${m}`)

        // ── módulos do app (carregam sob demanda) ──
        const mods: Record<string, Promise<Any>> = {}
        const lazy = (name: string, filter: Any, timeoutMs = 15000): Promise<Any> => {
            if (!mods[name]) {
                mods[name] = new Promise(resolve => {
                    const t = setTimeout(() => resolve(null), timeoutMs)
                    cleanup(
                        getModules(filter, (m: Any) => {
                            clearTimeout(t)
                            resolve(m)
                        }),
                    )
                })
            }
            return mods[name]
        }
        const Rest = () => lazy('rest', withProps<Any>('getAPIBaseURL', 'get'))
        const Users = () => lazy('users', withProps<Any>('getCurrentUser', 'getUser'))
        const Members = () => lazy('members', withProps<Any>('getMember', 'getNick'))
        const Guilds = () => lazy('guilds', withProps<Any>('getGuild', 'getRoles'))
        const Bot = () => lazy('bot', withProps<Any>('sendBotMessage'), 4000)

        // pré-carrega
        void Rest()
        void Users()
        void Members()
        void Guilds()
        void Bot()

        // ── mensagem efêmera (só você vê) ──
        let MessageActions: Any = null
        async function ephemeral(channelId: string, content: string) {
            const bot = await Bot()
            if (bot?.sendBotMessage) return bot.sendBotMessage(channelId, content)
            if (!MessageActions?.receiveMessage) return log('sem sendBotMessage/receiveMessage')
            const id = ((BigInt(Date.now()) - BigInt(1420070400000)) << BigInt(22)).toString()
            MessageActions.receiveMessage(channelId, {
                id,
                type: 0,
                content,
                channel_id: channelId,
                author: { id: '1', username: 'Relatório', discriminator: '0000', avatar: null, bot: true },
                attachments: [],
                embeds: [],
                mentions: [],
                mention_roles: [],
                pinned: false,
                mention_everyone: false,
                tts: false,
                timestamp: new Date().toISOString(),
                edited_timestamp: null,
                flags: 64,
                components: [],
            })
        }

        // ── REST do Discord ──
        async function dget(url: string, query?: Record<string, unknown>): Promise<Any> {
            const rest = await Rest()
            if (!rest) throw new Error('módulo REST do Discord não encontrado')
            const r = await rest.get({ url, query })
            return r?.body ?? r
        }

        async function fetchChannel(channelId: string, max = HISTORY, stopBefore?: number): Promise<Msg[]> {
            const out: Msg[] = []
            let before: string | undefined
            while (out.length < max) {
                let page: Any = await dget(`/channels/${channelId}/messages`, {
                    limit: 100,
                    ...(before ? { before } : {}),
                })
                if (typeof page === 'string') page = JSON.parse(page)
                if (!Array.isArray(page)) {
                    throw new Error(`resposta inesperada do Discord: ${JSON.stringify(page).slice(0, 150)}`)
                }
                if (!page.length) break
                for (const m of page) {
                    // embeds também contam (caso o relatório venha como embed)
                    const emb = (m.embeds ?? [])
                        .map((e: Any) => [e.title, e.description, ...(e.fields ?? []).map((f: Any) => `${f.name}: ${f.value}`)].join('\n'))
                        .join('\n')
                    out.push({ content: `${m.content ?? ''}\n${emb}`, timestamp: Date.parse(m.timestamp) })
                }
                before = page[page.length - 1].id
                if (page.length < 100) break
                if (stopBefore !== undefined && Date.parse(page[page.length - 1].timestamp) < stopBefore) break
            }
            return out.slice(0, max)
        }

        // ── Roblox ──
        async function robloxId(name: string): Promise<number | null> {
            const r = await fetch('https://users.roblox.com/v1/usernames/users', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ usernames: [name], excludeBannedUsers: false }),
            })
            if (!r.ok) return null
            const j = await r.json()
            return j?.data?.[0]?.id ?? null
        }

        /** true/false, ou null se não deu pra saber (inventário privado etc.) */
        async function ownsVip(id: number): Promise<boolean | null> {
            try {
                const r = await fetch(`https://inventory.roblox.com/v1/users/${id}/items/GamePass/${VIP_GAMEPASS}/is-owned`)
                if (r.ok) {
                    const j = await r.json()
                    if (typeof j === 'boolean') return j
                }
            } catch {}
            try {
                const r = await fetch(`https://inventory.roblox.com/v1/users/${id}/items/GamePass/${VIP_GAMEPASS}`)
                if (r.ok) {
                    const j = await r.json()
                    if (Array.isArray(j?.data)) return j.data.length > 0
                }
            } catch {}
            return null
        }

        // ── Discord da pessoa (Bloxlink, com reserva pelo apelido no servidor) ──
        const escRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

        async function isInGuild(userId: string): Promise<boolean> {
            if ((await Members())?.getMember?.(GUILD_ID, userId)) return true
            try {
                const p = await dget(`/users/${userId}/profile`, { with_mutual_guilds: false, guild_id: GUILD_ID })
                return !!p?.guild_member
            } catch {
                return false
            }
        }

        async function byDisplayName(nick: string): Promise<string[]> {
            const re = new RegExp(`(?<![\\w])${escRe(nick)}(?![\\w])`, 'i')
            const out = new Set<string>()
            try {
                const res = await dget(`/guilds/${GUILD_ID}/members/search`, { query: nick, limit: 10 })
                if (Array.isArray(res)) {
                    for (const m of res) {
                        const dn: string = m.nick ?? m.user?.global_name ?? m.user?.username ?? ''
                        if (re.test(dn) && m.user?.id) out.add(String(m.user.id))
                    }
                }
            } catch {}
            if (!out.size) {
                const all: Any = (await Members())?.getMembers?.(GUILD_ID)
                if (Array.isArray(all)) for (const m of all) if (m?.nick && re.test(m.nick)) out.add(String(m.userId))
            }
            return [...out]
        }

        let warnedKey = false
        /** Contas Discord (no servidor) ligadas ao nick. Falhas técnicas viram aviso; "não achei" é silencioso. */
        async function discordAccounts(nick: string, robloxIdNum: number | null, warns: string[]): Promise<string[]> {
            let ids: string[] = []
            if (!BLOXLINK_KEY || !BLOXLINK_GUILD_ID) {
                if (!warnedKey) {
                    warnedKey = true
                    warns.push('Bloxlink: chave/ID do servidor não configurados (secrets.ts) — usei só o apelido no servidor.')
                }
            } else if (robloxIdNum !== null) {
                try {
                    const r = await fetch(`https://api.blox.link/v4/public/guilds/${BLOXLINK_GUILD_ID}/roblox-to-discord/${robloxIdNum}`, {
                        headers: { Authorization: BLOXLINK_KEY },
                    })
                    if (r.ok) {
                        const j: Any = await r.json()
                        ids = Array.isArray(j?.discordIDs) ? j.discordIDs.map(String) : j?.discordID ? [String(j.discordID)] : []
                    } else if (r.status !== 404) {
                        warns.push(`Bloxlink: erro HTTP ${r.status} ao consultar "${nick}".`)
                    }
                } catch (e) {
                    warns.push(`Bloxlink: falha ao consultar "${nick}" (${String(e)}).`)
                }
            }
            const present: string[] = []
            for (const id of ids) if (await isInGuild(id)) present.push(id)
            return present.length ? present : byDisplayName(nick)
        }

        // alistamentos lidos uma vez só (cobrindo a promoção mais antiga necessária)
        let alist: Msg[] | null = null
        let alistFrom = Number.POSITIVE_INFINITY
        async function alistMessages(since: number): Promise<Msg[]> {
            if (!alist || since < alistFrom) {
                alist = await fetchChannel(ALIST_CHANNEL, ALIST_HISTORY, since - 86_400_000)
                alistFrom = since
            }
            return alist
        }

        // ── oficial / instrutor ──
        async function currentUserId(): Promise<string> {
            const users = await Users()
            const id = users?.getCurrentUser?.()?.id
            if (id) return id
            return (await dget('/users/@me')).id
        }

        async function instructorRole(userId: string): Promise<string | null> {
            let roleIds: string[] | undefined = (await Members())?.getMember?.(GUILD_ID, userId)?.roles
            if (!roleIds) {
                try {
                    const p = await dget(`/users/${userId}/profile`, { with_mutual_guilds: false, guild_id: GUILD_ID })
                    roleIds = p?.guild_member?.roles
                } catch {}
            }
            if (!roleIds?.length) return null

            let roles: Record<string, Any> | undefined = (await Guilds())?.getRoles?.(GUILD_ID)
            if (!roles) {
                try {
                    const list: Any[] = await dget(`/guilds/${GUILD_ID}/roles`)
                    roles = Object.fromEntries(list.map(r => [r.id, r]))
                } catch {}
            }
            if (!roles) return null

            let best: { idx: number; name: string } | null = null
            for (const rid of roleIds) {
                const name: string | undefined = roles[rid]?.name
                if (!name) continue
                // casa pela sigla entre colchetes, ex.: [ACN-T]
                const tag = name.match(/\[([A-Za-z]+(?:-[A-Za-z]+)*)\]/)?.[1]
                const idx = tag ? rankIndex(tag) : -1
                if (idx >= 0 && (!best || idx > best.idx)) best = { idx, name: name.trim().replace(/\.$/, '') }
            }
            return best?.name ?? null
        }

        // ── fluxo principal ──
        let rodando = false

        async function executar(channelId: string, text: string) {
            if (rodando) return ephemeral(channelId, '⏳ Já tem um relatório sendo gerado, aguarde.')
            rodando = true
            try {
                const cmd = parseCommand(text)
                if ('error' in cmd) return await ephemeral(channelId, `⚠️ ${cmd.error}`)

                // valida patentes
                for (const p of cmd.participants) {
                    if (rankIndex(p.tag) < 0) return await ephemeral(channelId, `⚠️ Patente desconhecida: [${p.tag}] (${p.nick}).`)
                    if (p.score >= MIN_SCORE && !nextRank(p.tag)) {
                        return await ephemeral(
                            channelId,
                            `⚠️ [${p.tag}] (${p.nick}) não é promovido por treinamento (só por mérito/decisão do alto escalão).`,
                        )
                    }
                }

                await ephemeral(channelId, '⏳ Verificando CDP e VIP, gerando o relatório…')

                const now = Date.now()
                const warns: string[] = []
                const candidates = cmd.participants.filter(p => p.score >= MIN_SCORE)

                // VIP (Roblox) — só se for realmente precisar (cdp:sim já deixa todos em CDP)
                const vip = new Map<string, boolean>()
                const robloxIds = new Map<string, number>()
                if (!cmd.cdp) {
                    await Promise.all(
                        candidates.map(async p => {
                            try {
                                const id = await robloxId(p.nick)
                                if (id === null) {
                                    warns.push(`Roblox: usuário "${p.nick}" não encontrado — tratei como sem VIP.`)
                                    return vip.set(p.nick, false)
                                }
                                robloxIds.set(p.nick, id)
                                const own = await ownsVip(id)
                                if (own === null) warns.push(`Roblox: não consegui ver o inventário de "${p.nick}" (privado?) — tratei como sem VIP.`)
                                vip.set(p.nick, own === true)
                            } catch (e) {
                                warns.push(`Roblox: falha ao consultar "${p.nick}" (${String(e)}) — tratei como sem VIP.`)
                                vip.set(p.nick, false)
                            }
                        }),
                    )
                }

                // CDP — canais de promoções/revogações
                const rows: Row[] = []
                let promo: Msg[] | null = null
                let revoke: Msg[] | null = null

                for (const p of cmd.participants) {
                    const isCand = p.score >= MIN_SCORE
                    if (!isCand) {
                        rows.push({ p, approved: false, inCdp: false, vip: false })
                        continue
                    }
                    if (cmd.cdp) {
                        rows.push({ p, approved: false, inCdp: true, vip: false })
                        continue
                    }

                    let inCdp = false
                    const isVip = vip.get(p.nick) ?? false
                    const r = RANKS[rankIndex(p.tag)]
                    const needsCheck = r.d !== undefined // IN e Cadete não têm dias
                    if (needsCheck) {
                        try {
                            promo ??= await fetchChannel(PROMO_CHANNEL)
                            let nick = p.nick
                            let found = findPromotion(promo, nick)
                            // trocou de conta? segue a cadeia de revogações (nick atual -> antigo)
                            for (let hop = 0; !found && hop < 5; hop++) {
                                revoke ??= await fetchChannel(REVOKE_CHANNEL)
                                const old = findOldNick(revoke, nick)
                                if (!old) break
                                warns.push(`${p.nick}: conta anterior "${old}" (transferência de conta em revogações).`)
                                nick = old
                                found = findPromotion(promo, nick)
                            }
                            if (!found) {
                                warns.push(`${p.nick}: não achei promoção em promoções nem em revogações — tratei como FORA de CDP. Confira manualmente.`)
                                warns.push(`[diag] promoções: ${promo.length} msgs lidas; ${mentionInfo(promo, nick)}. revogações: ${revoke?.length ?? 'não lidas'}.`)
                            } else {
                                if (found.to && found.to !== p.tag) {
                                    warns.push(`${p.nick}: em promoções consta [${found.to}], mas você informou [${p.tag}].`)
                                }
                                const st = cdpStatus(p.tag, isVip, found.date, now)
                                inCdp = st.inCdp
                                // 2º critério (Graduados): alistamentos desde a promoção >= cota
                                const quota = inCdp ? null : alistQuota(p.tag, isVip)
                                if (quota !== null) {
                                    try {
                                        const accounts = await discordAccounts(p.nick, robloxIds.get(p.nick) ?? null, warns)
                                        if (accounts.length) {
                                            const n = countAlistamentos(await alistMessages(found.date), accounts, found.date)
                                            if (n < quota) inCdp = true
                                        }
                                    } catch (e) {
                                        log(`alistamentos de ${p.nick}: ${String(e)}`) // sem Discord/leitura: segue como cumprido
                                    }
                                }
                                if (st.inCdp && st.endsAt) {
                                    warns.push(`${p.nick}: em CDP até ${fmtDate(st.endsAt)} às ${fmtTime(st.endsAt)}${isVip ? ' (VIP)' : ''}.`)
                                }
                            }
                        } catch (e) {
                            warns.push(`${p.nick}: falha ao ler os canais (${String(e)}) — tratei como FORA de CDP. Confira manualmente.`)
                        }
                    }
                    rows.push({ p, approved: !inCdp, inCdp, vip: isVip, newTag: nextRank(p.tag)! })
                }

                // oficial + instrutor
                const officerId = await currentUserId()
                const instructor = await instructorRole(officerId).catch(() => null)
                if (!instructor) warns.push('Não achei seu cargo da hierarquia no servidor — "Patente do instrutor" ficou n/a.')

                const report = buildReport({ officerId, aux: cmd.aux, instructor, rows, obs: cmd.obs, now })
                if (warns.length) await ephemeral(channelId, `⚠️ **Avisos**\n${warns.map(w => `• ${w}`).join('\n')}`)
                await ephemeral(channelId, report)
            } catch (e) {
                log(`erro: ${String(e)}`)
                await ephemeral(channelId, `❌ Erro ao gerar o relatório: ${String(e)}`)
            } finally {
                rodando = false
            }
        }

        // ── /ver nick_do_roblox: mostra o que o Bloxlink devolve (para conferência manual) ──
        async function describeUser(id: string): Promise<string> {
            let username = ''
            let nick = ''
            let inGuild = !!(await Members())?.getMember?.(GUILD_ID, id)
            try {
                const p = await dget(`/users/${id}/profile`, { with_mutual_guilds: false, guild_id: GUILD_ID })
                username = p?.user?.username ?? ''
                nick = p?.guild_member?.nick ?? ''
                if (p?.guild_member) inGuild = true
            } catch {}
            return `<@${id}> • \`${id}\`${username ? ` • usuário: ${username}` : ''}${nick ? ` • apelido: ${nick}` : ''} • ${inGuild ? '✅ está no servidor' : '❌ NÃO está no servidor'}`
        }

        async function verificar(channelId: string, text: string) {
            const nick = text
                .replace(/^\s*\/ver\b/i, '')
                .replace(/\[[^\]]*\]/g, '')
                .trim()
                .split(/\s+/)[0]
                ?.replace(/^@/, '')
            if (!nick) return ephemeral(channelId, '⚠️ Uso: `/ver nick_do_roblox`')
            await ephemeral(channelId, `⏳ Verificando **${nick}**…`)
            const out: string[] = [`🔎 **Verificação: ${nick}**`]
            try {
                const id = await robloxId(nick)
                if (id === null) {
                    out.push('• Roblox: usuário **não encontrado**.')
                } else {
                    out.push(`• Roblox: ${nick} • ID \`${id}\``)
                    if (!BLOXLINK_KEY || !BLOXLINK_GUILD_ID) {
                        out.push('• Bloxlink: chave/ID do servidor **não configurados** (secrets.ts).')
                    } else {
                        try {
                            const r = await fetch(`https://api.blox.link/v4/public/guilds/${BLOXLINK_GUILD_ID}/roblox-to-discord/${id}`, {
                                headers: { Authorization: BLOXLINK_KEY },
                            })
                            const raw = await r.text()
                            let ids: string[] = []
                            try {
                                const j: Any = JSON.parse(raw)
                                ids = Array.isArray(j?.discordIDs) ? j.discordIDs.map(String) : j?.discordID ? [String(j.discordID)] : []
                            } catch {}
                            out.push(`• Bloxlink: HTTP ${r.status} — ${ids.length} conta(s) vinculada(s)`)
                            for (const d of ids) out.push(`   ◦ ${await describeUser(d)}`)
                            if (!r.ok || !ids.length) out.push(`   ◦ resposta bruta: \`${raw.slice(0, 200).replace(/`/g, "'")}\``)
                        } catch (e) {
                            out.push(`• Bloxlink: falha na consulta (${String(e)})`)
                        }
                    }
                }
            } catch (e) {
                out.push(`• Roblox: falha na consulta (${String(e)})`)
            }
            try {
                const ap = await byDisplayName(nick)
                out.push(`• Reserva (apelido no servidor): ${ap.length ? '' : 'nenhum encontrado'}`)
                for (const d of ap) out.push(`   ◦ ${await describeUser(d)}`)
            } catch (e) {
                out.push(`• Reserva (apelido): falha (${String(e)})`)
            }
            await ephemeral(channelId, out.join('\n'))
        }

        cleanup(
            getModules(withProps<{ sendMessage: Any }>('sendMessage', 'receiveMessage'), (Actions: Any) => {
                MessageActions = Actions
                cleanup(
                    instead(Actions, 'sendMessage', (args: Any[], original: Any) => {
                        const [canal, mensagem, ...rest] = args
                        const conteudo: unknown = mensagem?.content
                        if (typeof conteudo === 'string' && /^\s*\/ver(\s|$)/i.test(conteudo)) {
                            void verificar(canal, conteudo)
                            return Promise.resolve()
                        }
                        if (typeof conteudo !== 'string' || !/^\s*\/pro(\s|$)/i.test(conteudo)) {
                            return original(canal, mensagem, ...rest)
                        }
                        void executar(canal, conteudo)
                        return Promise.resolve()
                    }),
                )
            }),
        )
    },
})
