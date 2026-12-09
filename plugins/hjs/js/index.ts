import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { instead } from '@valenced/patcher'
import { porExtenso, MAX, type Lang } from './numbers'

/**
 * /hjs inicio:0 fim:5 idioma:pt-br sufixo:" !" maiusculas:sim
 *
 * Igual ao /jjs, mas LETRA POR LETRA: "zero" vira "z", "e", "r", "o" (uma mensagem por letra).
 * Espaços e hifens não são enviados (nem no sufixo). O sufixo (se houver) também vai caractere por caractere, logo após a última letra de cada número.
 * Não há API de slash commands no Revenge Next, então o plugin intercepta o
 * envio de mensagens (MessageActions.sendMessage): se o texto começa com "/hjs",
 * a mensagem NÃO é enviada e, no lugar, as letras são enviadas uma a uma.
 */

type SendMessage = (channelId: string, message: any, ...rest: any[]) => any

const MIN_INTERVALO = 1000 // ms (abaixo disso o Discord aplica rate limit)
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

const COM = 'áàâãäéèêëíìîïóòôõöúùûüç'
const SEM = 'aaaaaeeeeiiiiooooouuuuc'
const semAcento = (s: string) =>
    s.toLowerCase().replace(/[áàâãäéèêëíìîïóòôõöúùûüç]/g, c => SEM[COM.indexOf(c)])

function parseArgs(texto: string): Record<string, string> {
    const out: Record<string, string> = {}
    // chave:valor | chave:"valor com espaços"
    for (const m of texto.matchAll(/([A-Za-z\u00C0-\u00FF_]+):("([^"]*)"|\S+)/g)) {
        out[semAcento(m[1])] = m[3] ?? m[2]
    }
    return out
}

const sim = (v?: string) => ['sim', 's', 'true', '1', 'yes', 'y'].includes(semAcento(v ?? ''))

function normalizaIdioma(v?: string): Lang {
    const s = semAcento(v ?? 'pt-br')
    if (s.startsWith('en')) return 'en'
    if (s.startsWith('es')) return 'es'
    return 'pt-br'
}

export default plugin({
    start({ cleanup, logger }) {
        let rodando = false
        let cancelar = false
        cleanup(() => {
            cancelar = true
        })

        const aviso = (msg: string) => logger.log(`[hjs] ${msg}`)

        async function executar(canal: string, args: Record<string, string>, enviar: SendMessage, rest: any[]) {
            if (sim(args.parar) || 'parar' in args) {
                cancelar = true
                return
            }
            if (rodando) return aviso('já existe uma contagem em andamento (use /hjs parar:sim)')

            const inicio = Number.parseInt(args.inicio ?? '', 10)
            const fim = Number.parseInt(args.fim ?? '', 10)
            if (Number.isNaN(inicio) || Number.isNaN(fim)) return aviso('uso: /hjs inicio:0 fim:5 [idioma:pt-br] [sufixo:" !"] [maiusculas:sim]')
            if (Math.min(inicio, fim) < 0 || Math.max(inicio, fim) > MAX) return aviso(`use números entre 0 e ${MAX}`)

            const idioma = normalizaIdioma(args.idioma)
            const sufixo = args.sufixo ?? ''
            const caps = sim(args.maiusculas)
            const intervalo = Math.max(MIN_INTERVALO, Number.parseInt(args.intervalo ?? '', 10) || MIN_INTERVALO)
            const passo = inicio <= fim ? 1 : -1 // aceita contagem regressiva
            const total = Math.abs(fim - inicio) + 1

            // monta a fila de mensagens: uma por letra
            const fila: string[] = []
            for (let i = 0, n = inicio; i < total; i++, n += passo) {
                let texto = porExtenso(n, idioma)
                if (caps) texto = texto.toLocaleUpperCase(idioma === 'pt-br' ? 'pt-BR' : idioma)
                const letras = Array.from(texto).filter(c => /[\p{L}\p{N}]/u.test(c))
                fila.push(...letras, ...Array.from(sufixo).filter(c => /\S/.test(c))) // sufixo também letra por letra
            }

            rodando = true
            cancelar = false
            try {
                for (let i = 0; i < fila.length && !cancelar; i++) {
                    await enviar(
                        canal,
                        { content: fila[i], tts: false, invalidEmojis: [], validNonShortcutEmojis: [] },
                        ...rest,
                    )
                    if (i < fila.length - 1) await sleep(intervalo)
                }
            } catch (e) {
                logger.log(`[hjs] erro: ${String(e)}`)
            } finally {
                rodando = false
                cancelar = false
            }
        }

        cleanup(
            getModules(withProps<{ sendMessage: SendMessage }>('sendMessage', 'receiveMessage'), MessageActions => {
                cleanup(
                    instead(MessageActions, 'sendMessage', (args: any[], original: SendMessage) => {
                        const [canal, mensagem, ...rest] = args
                        const conteudo: unknown = mensagem?.content
                        if (typeof conteudo !== 'string' || !/^\/hjs(\s|$)/i.test(conteudo)) {
                            return original(canal, mensagem, ...rest)
                        }
                        // não envia o "/hjs ..."; roda a contagem em segundo plano
                        void executar(canal, parseArgs(conteudo), original, rest)
                        return Promise.resolve()
                    }),
                )
            }),
        )
    },
})
