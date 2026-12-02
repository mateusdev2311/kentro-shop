import { ES } from './i18n-es';

// Idioma do catálogo do link do atendimento. A chave de cada texto é o próprio texto em português:
// o código continua legível e, em 'pt', t() devolve o texto como está. Em 'es', o texto vem do dicionário
// (faltando, fica o português). Definido uma vez na abertura do link (o mesmo link não muda de idioma).

export type Idioma = 'pt' | 'es';

let atual: Idioma = 'pt';

export function definirIdioma(i: Idioma): void {
  atual = i === 'es' ? 'es' : 'pt';
}

export function idiomaAtual(): Idioma {
  return atual;
}

/** Locale das datas e do atributo lang da página. */
export function localeAtual(): string {
  return atual === 'es' ? 'es' : 'pt-BR';
}

/** Texto no idioma atual; "{nome}" é trocado por vars.nome nos dois idiomas. */
export function t(texto: string, vars?: Record<string, string | number>): string {
  const base = atual === 'es' ? (ES[texto] ?? texto) : texto;
  if (!vars) return base;
  return base.replace(/\{(\w+)\}/g, (marca, nome: string) => (nome in vars ? String(vars[nome]) : marca));
}

/**
 * Mensagens que o próprio catálogo monta em api.ts (sem conexão, erro sem mensagem) chegam em português;
 * aqui viram o idioma da tela. As que vêm do servidor já chegam no idioma certo e passam como estão.
 */
export function traduzirMensagemDaApi(mensagem: string): string {
  switch (mensagem) {
    case 'Sem conexão. Verifique a internet e tente de novo.':
      return t('Sem conexão. Verifique a internet e tente de novo.');
    case 'Não foi possível concluir. Tente de novo.':
      return t('Não foi possível concluir. Tente de novo.');
    default:
      return mensagem;
  }
}
