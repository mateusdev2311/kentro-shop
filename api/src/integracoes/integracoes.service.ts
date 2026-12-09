import { Inject, Injectable } from '@nestjs/common';
import { CatalogoKentroService } from '../catalogo-kentro/catalogo-kentro.service';
import { ConfigApp, CONFIG_APP } from '../comum/config';
import { cifrar, decifrar } from '../comum/cripto';
import { ErroApi } from '../comum/erros';
import { PrismaService } from '../comum/prisma.service';
import { NICHOS, nichoDe } from '../conectores/demonstracao/nichos';
import { ABRIR_BANCO, AbrirBanco } from '../conectores/nucleo/banco';
import { ChamadaRegistrada, criarClienteHttp } from '../conectores/nucleo/cliente-http';
import { Conector, CtxConector } from '../conectores/nucleo/conector';
import { enderecoPublicoHttps, verificarDestino } from '../conectores/nucleo/destino';
import { ErroConector, RecusadoPelaPlataforma, SemIntegracao } from '../conectores/nucleo/erros';
import { RegistroConectores } from '../conectores/nucleo/registro';

/** O Prisma tipa Bytes como Uint8Array<ArrayBuffer>; o Buffer do Node precisa ser copiado. */
const paraBytes = (b: Buffer): Uint8Array<ArrayBuffer> => new Uint8Array(b);

function hostDe(url: string | undefined): string {
  try {
    return url ? new URL(url).host.toLowerCase() : '';
  } catch {
    return '';
  }
}

/** Valor que a leitura devolve no lugar de um segredo. Reenviá-lo mantém o valor gravado. */
export const MASCARA = '••••';

/** Máximo de unidades (filiais) por loja. */
export const MAX_UNIDADES = 100;
/** Guardado com as credenciais da unidade: para onde iam os segredos dela quando foram digitados (o endereço da integração). */
const DESTINO_UNIDADE = '_destino';

export interface UnidadeLida {
  id: string;
  nome: string;
  atendentes: number[];
  filas: number[];
  padrao: boolean;
  status: 'pendente' | 'ok' | 'erro';
  ultimoTesteEm: Date | null;
  ultimoErro: string | null;
  credenciais: Record<string, string>;
}

/** De onde vem o atendimento: o atendente (usuário da Kentro) e a fila. O atendente decide; a fila é a reserva. */
export interface LocalDoAtendimento {
  atendenteId?: number | null;
  fila?: number | null;
}

/** Teste da unidade: responde antes dos 30 s em que o servidor da Kentro desiste da chamada. */
export const LIMITE_TESTE_UNIDADE_MS = 25_000;

const idValido = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;

/** A unidade do atendente; sem ela, a da fila. null = nenhuma (vale a padrão). */
export async function buscarUnidadeDoLocal(prisma: PrismaService, lojaId: string, local: LocalDoAtendimento): Promise<string | null> {
  if (idValido(local.atendenteId)) {
    const u = await prisma.unidadeLoja.findFirst({ where: { lojaId, atendentes: { has: local.atendenteId } }, orderBy: { criadoEm: 'asc' }, select: { id: true } });
    if (u) return u.id;
  }
  if (idValido(local.fila)) {
    const u = await prisma.unidadeLoja.findFirst({ where: { lojaId, filas: { has: local.fila } }, orderBy: { criadoEm: 'asc' }, select: { id: true } });
    if (u) return u.id;
  }
  return null;
}

export interface DadosUnidade {
  nome: string;
  atendentes?: number[];
  filas: number[];
  padrao?: boolean;
  credenciais: Record<string, unknown>;
}

export interface IntegracaoLida {
  plataforma: string;
  status: 'pendente' | 'ok' | 'erro';
  ultimoTesteEm: Date | null;
  ultimoErro: string | null;
  credenciais: Record<string, string>;
  /** Plataforma com OAuth: a loja já autorizou o app. */
  conectada?: boolean;
}

@Injectable()
export class IntegracoesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registro: RegistroConectores,
    @Inject(CONFIG_APP) private readonly config: ConfigApp,
    private readonly catalogoKentro: CatalogoKentroService,
    @Inject(ABRIR_BANCO) private readonly abrirBanco: AbrirBanco,
  ) {}

  async salvar(lojaId: string, plataforma: string, recebidas: Record<string, unknown>): Promise<void> {
    const conector = this.registro.obter(plataforma);
    // Gravar pelo formulário apagaria o token que a autorização deu.
    if (conector.capacidades.oauth) {
      throw new ErroApi(400, 'USE_CONECTAR', `Para a ${conector.nome}, use o botão "Conectar ${conector.nome}".`);
    }
    const declaradas = new Map(conector.camposDeCredencial.map((c) => [c.chave, c]));
    const desconhecidas = Object.keys(recebidas).filter((k) => !declaradas.has(k));
    if (desconhecidas.length) throw new ErroApi(400, 'ENTRADA_INVALIDA', `Campo desconhecido: ${desconhecidas.join(', ')}.`);

    const novos: Record<string, string> = {};
    for (const campo of conector.camposDeCredencial) {
      const bruto = recebidas[campo.chave];
      if (bruto !== undefined && typeof bruto !== 'string') {
        throw new ErroApi(400, 'ENTRADA_INVALIDA', `O campo ${campo.rotulo} precisa ser texto.`);
      }
      novos[campo.chave] = (bruto ?? '').trim();
      if (campo.tipo === 'select' && novos[campo.chave] && !campo.opcoes?.some((o) => o.valor === novos[campo.chave])) {
        throw new ErroApi(400, 'ENTRADA_INVALIDA', `Escolha uma das opções do campo ${campo.rotulo}.`);
      }
      // A API chama este endereço a partir do servidor: só https público (proteção contra SSRF).
      if (campo.tipo === 'url' && novos[campo.chave] && !enderecoPublicoHttps(novos[campo.chave])) {
        throw new ErroApi(400, 'ENTRADA_INVALIDA', `O campo ${campo.rotulo} precisa começar com https:// e apontar para um endereço público.`);
      }
    }

    const anteriores = await this.credenciaisGravadas(lojaId, plataforma);
    const camposUrl = conector.camposDeCredencial.filter((c) => c.tipo === 'url');
    /** Para onde vai o segredo `chave` com estas credenciais. */
    const destino = (credenciais: Record<string, string> | null | undefined, chave: string) => {
      if (!credenciais || !conector.destino) return '';
      try {
        const d = conector.destino(credenciais);
        return typeof d === 'string' ? d : (d[chave] ?? '');
      } catch {
        return (Object.values(credenciais).join('|') || '').toLowerCase(); // inválido: qualquer mudança conta
      }
    };
    const urlMudou = camposUrl.some((c) => hostDe(novos[c.chave]) !== hostDe(anteriores?.[c.chave]));
    // Reaproveitar o segredo gravado com outro endereço o enviaria para um servidor diferente.
    const mascarados = conector.camposDeCredencial.filter(
      (c) => c.tipo === 'segredo' && novos[c.chave] === MASCARA && (urlMudou || (!!anteriores && destino(novos, c.chave) !== destino(anteriores, c.chave))),
    );
    if (mascarados.length) {
      throw new ErroApi(400, 'ENTRADA_INVALIDA', `Ao trocar o endereço, digite de novo: ${mascarados.map((c) => c.rotulo).join(', ')}.`);
    }

    const credenciais: Record<string, string> = {};
    for (const campo of conector.camposDeCredencial) {
      let valor = novos[campo.chave];
      if (campo.tipo === 'segredo' && valor === MASCARA) valor = anteriores?.[campo.chave] ?? '';
      if (campo.obrigatorio && !valor) throw new ErroApi(400, 'ENTRADA_INVALIDA', `Preencha o campo ${campo.rotulo}.`);
      if (valor) credenciais[campo.chave] = valor;
    }
    const invalida = conector.validarCredenciais?.(credenciais);
    if (invalida) throw new ErroApi(400, 'ENTRADA_INVALIDA', invalida);

    await this.gravar(lojaId, conector, credenciais);
  }

  /** Credenciais que vieram da autorização (OAuth), já trocadas pelo conector. */
  async salvarAutorizacao(lojaId: string, plataforma: string, credenciais: Record<string, string>): Promise<void> {
    await this.gravar(lojaId, this.registro.obter(plataforma), credenciais);
  }

  private async gravar(lojaId: string, conector: Conector, credenciais: Record<string, string>): Promise<void> {
    const { cifrado, iv } = cifrar(JSON.stringify(credenciais), this.config.chaveMestra);
    const dados = {
      plataforma: conector.id,
      credenciaisCifradas: paraBytes(cifrado),
      iv: paraBytes(iv),
      status: 'pendente' as const,
      ultimoErro: null,
      idExterno: conector.idExterno?.(credenciais) ?? null,
    };
    const anterior = await this.prisma.integracao.findUnique({ where: { lojaId }, select: { plataforma: true } });
    await this.prisma.integracao.upsert({ where: { lojaId }, create: { lojaId, ...dados }, update: dados });
    if (anterior && anterior.plataforma !== conector.id) {
      await this.catalogoKentro.apagar(lojaId);
      // As unidades guardam campos da plataforma anterior (ex.: CNPJ e chave do ERP).
      await this.prisma.unidadeLoja.deleteMany({ where: { lojaId } });
    }
  }

  /**
   * Como o pedido é criado na plataforma ao finalizar, ou null (o atendente fecha a venda): modo "criar pedido",
   * conector que sabe criar e, se ele pede configuração (ex.: código de parceiro do ERP), já configurado.
   */
  async pedidoNaPlataforma(lojaId: string, modoPedido: string): Promise<{ pagamentoNaEntrega: boolean } | null> {
    if (modoPedido !== 'criar_pedido') return null;
    const linha = await this.prisma.integracao.findUnique({ where: { lojaId } });
    if (!linha) return null;
    const conector = this.registro.listar().find((c) => c.id === linha.plataforma);
    if (!conector?.capacidades.criarPedido || !conector.criarPedido) return null;
    if (conector.criaPedido && !conector.criaPedido(this.decifrarCredenciais(linha.credenciaisCifradas, linha.iv))) return null;
    return { pagamentoNaEntrega: !!conector.pagamentoNaEntrega };
  }

  /** A loja vende pela loja de demonstração (só nela os textos em espanhol dos produtos de exemplo valem). */
  async usaDemonstracao(lojaId: string): Promise<boolean> {
    const linha = await this.prisma.integracao.findUnique({ where: { lojaId }, select: { plataforma: true } });
    return linha?.plataforma === 'demonstracao';
  }

  /**
   * Loja na demonstração: os ramos de loja que o atendente pode escolher ao gerar o link e o ramo padrão (o da
   * integração). null = a loja não usa a demonstração.
   */
  async ramosDaDemonstracao(lojaId: string): Promise<{ padrao: string; ramos: { id: string; nome: string; loja: string }[] } | null> {
    const linha = await this.prisma.integracao.findUnique({ where: { lojaId } });
    if (linha?.plataforma !== 'demonstracao') return null;
    const credenciais = this.decifrarCredenciais(linha.credenciaisCifradas, linha.iv);
    return {
      padrao: nichoDe(credenciais.nicho).id,
      ramos: NICHOS.map((n) => ({ id: n.id, nome: n.nome, loja: n.loja.nome })),
    };
  }

  /** Depois da autorização: o que o conector precisa fazer na plataforma (ex.: registrar webhooks). */
  async aoConectar(lojaId: string): Promise<void> {
    const { conector, ctx } = await this.contexto(lojaId);
    await conector.aoConectar?.(ctx);
  }

  /** Contexto para concluir a autorização: ainda sem credenciais, só o cliente HTTP do conector. */
  contextoDeAutorizacao(lojaId: string, plataforma: string): { conector: Conector; ctx: CtxConector } {
    const conector = this.registro.obter(plataforma);
    return { conector, ctx: this.criarContexto(lojaId, conector, {}) };
  }

  async ler(lojaId: string): Promise<IntegracaoLida> {
    const linha = await this.prisma.integracao.findUnique({ where: { lojaId } });
    if (!linha) throw new ErroApi(404, 'NAO_ENCONTRADO', 'Esta loja ainda não configurou a integração.');
    const conector = this.registro.obter(linha.plataforma);
    const credenciais = this.decifrarCredenciais(linha.credenciaisCifradas, linha.iv);
    const mascaradas: Record<string, string> = {};
    for (const campo of conector.camposDeCredencial) {
      const valor = credenciais[campo.chave];
      if (valor !== undefined) mascaradas[campo.chave] = campo.tipo === 'segredo' ? MASCARA : valor;
    }
    return {
      plataforma: linha.plataforma,
      status: linha.status,
      ultimoTesteEm: linha.ultimoTesteEm,
      ultimoErro: linha.ultimoErro,
      credenciais: mascaradas,
      ...(conector.capacidades.oauth ? { conectada: Object.keys(credenciais).length > 0 } : {}),
    };
  }

  async testar(lojaId: string): Promise<{ ok: true; nomeLoja?: string } | { ok: false; mensagem: string }> {
    const { conector, ctx } = await this.contexto(lojaId);
    let resultado: { ok: true; nomeLoja?: string } | { ok: false; mensagem: string };
    try {
      resultado = await conector.testarConexao(ctx);
    } catch (e) {
      if (!(e instanceof ErroConector)) throw e;
      resultado = { ok: false, mensagem: e.message };
    }
    await this.prisma.integracao.update({
      where: { lojaId },
      data: { status: resultado.ok ? 'ok' : 'erro', ultimoTesteEm: new Date(), ultimoErro: resultado.ok ? null : resultado.mensagem },
    });
    if (resultado.ok) {
      await this.prisma.loja.updateMany({ where: { id: lojaId, status: 'pendente_integracao' }, data: { status: 'ativa' } });
    }
    return resultado;
  }

  /**
   * Conector e contexto da loja, com as credenciais decifradas só para esta chamada. Conector por unidade (filial): as
   * credenciais da unidade (a pedida, ou a padrão) completam as da integração e o catálogo é a cópia dela.
   * `unidade` = a chave da cópia do catálogo ("" na loja sem unidades). `exata`: a unidade pedida e nenhuma outra (pedido
   * feito numa filial: status e cancelamento nunca vão para o CNPJ de outra). `semUnidade`: só as credenciais da
   * integração, sem exigir unidade cadastrada (ex.: o FTP das fotos, que é da loja toda).
   */
  async contexto(
    lojaId: string,
    unidadeId?: string | null,
    opcoes: { exata?: boolean; semUnidade?: boolean } = {},
  ): Promise<{ conector: Conector; ctx: CtxConector; unidade: string }> {
    const linha = await this.prisma.integracao.findUnique({ where: { lojaId } });
    if (!linha) throw new SemIntegracao();
    const conector = this.registro.obter(linha.plataforma);
    let credenciais = this.decifrarCredenciais(linha.credenciaisCifradas, linha.iv);
    let unidade = '';
    if (conector.camposDeUnidade && !opcoes.semUnidade) {
      const u = await this.unidadeEscolhida(lojaId, unidadeId);
      if (!u) throw new RecusadoPelaPlataforma('Cadastre ao menos uma unidade (filial) na aba Integração.');
      if (opcoes.exata && unidadeId && u.id !== unidadeId) {
        throw new RecusadoPelaPlataforma('A filial deste pedido foi removida do Kentro Shop: confira o pedido direto no sistema da loja.');
      }
      const { [DESTINO_UNIDADE]: destino, ...daUnidade } = this.decifrarCredenciais(u.credenciaisCifradas, u.iv);
      // A chave da unidade foi digitada para outro endereço: não vai para o endereço novo sem ser digitada de novo.
      if ((destino ?? '') !== this.destinoDaUnidade(conector, credenciais)) {
        throw new RecusadoPelaPlataforma(`O endereço da integração mudou: digite de novo os segredos da unidade ${u.nome}.`);
      }
      credenciais = { ...credenciais, ...daUnidade };
      unidade = u.id;
    }
    return { conector, ctx: this.criarContexto(lojaId, conector, credenciais, unidade), unidade };
  }

  /** Chave da cópia do catálogo para a unidade pedida (ou a padrão); "" na loja sem unidades. Não decifra nada. */
  async chaveDoCatalogo(lojaId: string, unidadeId?: string | null): Promise<string> {
    const linha = await this.prisma.integracao.findUnique({ where: { lojaId }, select: { plataforma: true } });
    const conector = linha ? this.registro.listar().find((c) => c.id === linha.plataforma) : undefined;
    if (!conector?.camposDeUnidade) return '';
    return (await this.unidadeEscolhida(lojaId, unidadeId))?.id ?? '';
  }

  /** Ids das unidades da loja (a padrão primeiro). Vazio na loja sem unidades. */
  async idsDasUnidades(lojaId: string): Promise<string[]> {
    const unidades = await this.prisma.unidadeLoja.findMany({ where: { lojaId }, orderBy: [{ padrao: 'desc' }, { criadoEm: 'asc' }], select: { id: true } });
    return unidades.map((u) => u.id);
  }

  /** A unidade pedida (se ainda existe na loja) ou a padrão (sem padrão marcada, a mais antiga). */
  private async unidadeEscolhida(lojaId: string, unidadeId?: string | null) {
    const pedida = unidadeId ? await this.prisma.unidadeLoja.findFirst({ where: { id: unidadeId, lojaId } }) : null;
    return pedida ?? this.prisma.unidadeLoja.findFirst({ where: { lojaId }, orderBy: [{ padrao: 'desc' }, { criadoEm: 'asc' }] });
  }

  /** Unidade do atendimento: a do atendente; sem ela, a da fila. null = nenhuma (vale a padrão) ou a loja não usa unidades. */
  unidadeDoLocal(lojaId: string, local: LocalDoAtendimento): Promise<string | null> {
    return buscarUnidadeDoLocal(this.prisma, lojaId, local);
  }

  /** Para onde vão os segredos das unidades: os endereços (campos url) da integração. */
  private destinoDaUnidade(conector: Conector, credenciais: Record<string, string>): string {
    return conector.camposDeCredencial
      .filter((c) => c.tipo === 'url')
      .map((c) => hostDe(credenciais[c.chave]))
      .join('|');
  }

  private async conectorDeUnidades(lojaId: string): Promise<{ conector: Conector; credenciais: Record<string, string> }> {
    const linha = await this.prisma.integracao.findUnique({ where: { lojaId } });
    if (!linha) throw new ErroApi(404, 'NAO_ENCONTRADO', 'Esta loja ainda não configurou a integração.');
    const conector = this.registro.obter(linha.plataforma);
    if (!conector.camposDeUnidade) throw new ErroApi(409, 'SEM_UNIDADES', `A ${conector.nome} não usa unidades (filiais).`);
    return { conector, credenciais: this.decifrarCredenciais(linha.credenciaisCifradas, linha.iv) };
  }

  async listarUnidades(lojaId: string): Promise<UnidadeLida[]> {
    const linha = await this.prisma.integracao.findUnique({ where: { lojaId }, select: { plataforma: true } });
    const conector = linha ? this.registro.listar().find((c) => c.id === linha.plataforma) : undefined;
    if (!conector?.camposDeUnidade) return [];
    const unidades = await this.prisma.unidadeLoja.findMany({ where: { lojaId }, orderBy: [{ padrao: 'desc' }, { criadoEm: 'asc' }] });
    return unidades.map((u) => this.unidadeLida(conector, u));
  }

  private unidadeLida(
    conector: Conector,
    u: { id: string; nome: string; atendentes: number[]; filas: number[]; padrao: boolean; status: 'pendente' | 'ok' | 'erro'; ultimoTesteEm: Date | null; ultimoErro: string | null; credenciaisCifradas: Uint8Array; iv: Uint8Array },
  ): UnidadeLida {
    const credenciais = this.decifrarCredenciais(u.credenciaisCifradas, u.iv);
    const mascaradas: Record<string, string> = {};
    for (const campo of conector.camposDeUnidade ?? []) {
      const valor = credenciais[campo.chave];
      if (valor !== undefined) mascaradas[campo.chave] = campo.tipo === 'segredo' ? MASCARA : valor;
    }
    return { id: u.id, nome: u.nome, atendentes: u.atendentes, filas: u.filas, padrao: u.padrao, status: u.status, ultimoTesteEm: u.ultimoTesteEm, ultimoErro: u.ultimoErro, credenciais: mascaradas };
  }

  /** Cria (id null) ou altera uma unidade. Segredo mascarado mantém o gravado, se o endereço da integração não mudou. */
  async salvarUnidade(lojaId: string, id: string | null, dados: DadosUnidade): Promise<UnidadeLida> {
    const { conector, credenciais: daIntegracao } = await this.conectorDeUnidades(lojaId);
    const campos = conector.camposDeUnidade!;
    const anterior = id ? await this.prisma.unidadeLoja.findFirst({ where: { id, lojaId } }) : null;
    if (id && !anterior) throw new ErroApi(404, 'NAO_ENCONTRADO', 'Unidade não encontrada.');
    if (!anterior && (await this.prisma.unidadeLoja.count({ where: { lojaId } })) >= MAX_UNIDADES) {
      throw new ErroApi(400, 'LIMITE', `A loja pode ter até ${MAX_UNIDADES} unidades.`);
    }
    const nome = String(dados.nome ?? '').replace(/\s+/g, ' ').trim();
    if (!nome || nome.length > 80) throw new ErroApi(400, 'ENTRADA_INVALIDA', 'Dê um nome à unidade (até 80 caracteres).');

    const declaradas = new Set(campos.map((c) => c.chave));
    const desconhecidas = Object.keys(dados.credenciais ?? {}).filter((k) => !declaradas.has(k));
    if (desconhecidas.length) throw new ErroApi(400, 'ENTRADA_INVALIDA', `Campo desconhecido: ${desconhecidas.join(', ')}.`);
    const destino = this.destinoDaUnidade(conector, daIntegracao);
    const gravadas = anterior ? this.decifrarCredenciais(anterior.credenciaisCifradas, anterior.iv) : {};
    const mesmoDestino = (gravadas[DESTINO_UNIDADE] ?? '') === destino;
    const credenciais: Record<string, string> = {};
    for (const campo of campos) {
      const bruto = dados.credenciais?.[campo.chave];
      if (bruto !== undefined && typeof bruto !== 'string') throw new ErroApi(400, 'ENTRADA_INVALIDA', `O campo ${campo.rotulo} precisa ser texto.`);
      let valor = (bruto ?? '').trim();
      if (campo.tipo === 'select' && valor && !campo.opcoes?.some((o) => o.valor === valor)) {
        throw new ErroApi(400, 'ENTRADA_INVALIDA', `Escolha uma das opções do campo ${campo.rotulo}.`);
      }
      if (campo.tipo === 'segredo' && valor === MASCARA) {
        if (!mesmoDestino) throw new ErroApi(400, 'ENTRADA_INVALIDA', `O endereço da integração mudou: digite de novo ${campo.rotulo}.`);
        valor = gravadas[campo.chave] ?? '';
      }
      if (campo.obrigatorio && !valor) throw new ErroApi(400, 'ENTRADA_INVALIDA', `Preencha o campo ${campo.rotulo}.`);
      if (valor) credenciais[campo.chave] = valor;
    }
    const invalida = conector.validarUnidade?.({ ...daIntegracao, ...credenciais });
    if (invalida) throw new ErroApi(400, 'ENTRADA_INVALIDA', invalida);

    const atendentes = [...new Set((dados.atendentes ?? []).filter((a) => Number.isInteger(a) && a > 0))].slice(0, 500);
    if (atendentes.length) {
      const outras = await this.prisma.unidadeLoja.findMany({ where: { lojaId, atendentes: { hasSome: atendentes }, ...(anterior ? { id: { not: anterior.id } } : {}) } });
      const repetida = outras[0];
      if (repetida) {
        const atendente = atendentes.find((a) => repetida.atendentes.includes(a));
        throw new ErroApi(400, 'ENTRADA_INVALIDA', `O atendente ${atendente} já é da unidade ${repetida.nome}: cada atendente atende uma unidade só.`);
      }
    }
    const filas = [...new Set((dados.filas ?? []).filter((f) => Number.isInteger(f) && f > 0))].slice(0, 200);
    if (filas.length) {
      const outras = await this.prisma.unidadeLoja.findMany({ where: { lojaId, filas: { hasSome: filas }, ...(anterior ? { id: { not: anterior.id } } : {}) } });
      const repetida = outras[0];
      if (repetida) {
        const fila = filas.find((f) => repetida.filas.includes(f));
        throw new ErroApi(400, 'ENTRADA_INVALIDA', `A fila ${fila} já é da unidade ${repetida.nome}: cada fila atende uma unidade só.`);
      }
    }

    const { cifrado, iv } = cifrar(JSON.stringify({ ...credenciais, [DESTINO_UNIDADE]: destino }), this.config.chaveMestra);
    const primeira = !(await this.prisma.unidadeLoja.count({ where: { lojaId, ...(anterior ? { id: { not: anterior.id } } : {}) } }));
    const padrao = primeira || !!dados.padrao || (!!anterior?.padrao && dados.padrao !== false);
    const gravada = await this.prisma.$transaction(async (tx) => {
      if (padrao) await tx.unidadeLoja.updateMany({ where: { lojaId, padrao: true, ...(anterior ? { id: { not: anterior.id } } : {}) }, data: { padrao: false } });
      const dadosGravados = { nome, atendentes, filas, padrao, credenciaisCifradas: paraBytes(cifrado), iv: paraBytes(iv), status: 'pendente' as const, ultimoErro: null };
      const u = anterior
        ? await tx.unidadeLoja.update({ where: { id: anterior.id }, data: dadosGravados })
        : await tx.unidadeLoja.create({ data: { lojaId, ...dadosGravados } });
      // Sempre uma padrão: tirar a marca da única padrão passa a marca para a mais antiga.
      if (!(await tx.unidadeLoja.count({ where: { lojaId, padrao: true } }))) {
        const maisAntiga = await tx.unidadeLoja.findFirst({ where: { lojaId }, orderBy: { criadoEm: 'asc' } });
        if (maisAntiga) await tx.unidadeLoja.update({ where: { id: maisAntiga.id }, data: { padrao: true } });
      }
      return tx.unidadeLoja.findUniqueOrThrow({ where: { id: u.id } });
    });
    return this.unidadeLida(conector, gravada);
  }

  async removerUnidade(lojaId: string, id: string): Promise<void> {
    const u = await this.prisma.unidadeLoja.findFirst({ where: { id, lojaId } });
    if (!u) throw new ErroApi(404, 'NAO_ENCONTRADO', 'Unidade não encontrada.');
    await this.prisma.unidadeLoja.delete({ where: { id } });
    await this.catalogoKentro.apagarUnidade(lojaId, id);
    if (u.padrao) {
      const maisAntiga = await this.prisma.unidadeLoja.findFirst({ where: { lojaId }, orderBy: { criadoEm: 'asc' } });
      if (maisAntiga) await this.prisma.unidadeLoja.update({ where: { id: maisAntiga.id }, data: { padrao: true } });
    }
  }

  /** Testa a conexão da unidade (o CNPJ e a chave dela) e guarda o resultado. */
  async testarUnidade(lojaId: string, id: string): Promise<{ ok: true; nomeLoja?: string } | { ok: false; mensagem: string }> {
    const u = await this.prisma.unidadeLoja.findFirst({ where: { id, lojaId }, select: { id: true } });
    if (!u) throw new ErroApi(404, 'NAO_ENCONTRADO', 'Unidade não encontrada.');
    let resultado: { ok: true; nomeLoja?: string } | { ok: false; mensagem: string };
    try {
      const { conector, ctx } = await this.contexto(lojaId, id);
      // A tela chama pelo servidor da Kentro, que desiste em 30 s: responde antes, com o motivo.
      let espera: NodeJS.Timeout | undefined;
      const limite = new Promise<{ ok: false; mensagem: string }>((r) => {
        espera = setTimeout(
          () => r({ ok: false, mensagem: `A API do ERP não respondeu em ${Math.round(LIMITE_TESTE_UNIDADE_MS / 1000)} segundos. Tente de novo em instantes; se continuar, fale com a Automatiza.` }),
          LIMITE_TESTE_UNIDADE_MS,
        );
      });
      try {
        resultado = await Promise.race([conector.testarConexao(ctx), limite]);
      } finally {
        clearTimeout(espera);
      }
    } catch (e) {
      if (!(e instanceof ErroConector)) throw e;
      resultado = { ok: false, mensagem: e.message };
    }
    await this.prisma.unidadeLoja.update({
      where: { id },
      data: { status: resultado.ok ? 'ok' : 'erro', ultimoTesteEm: new Date(), ultimoErro: resultado.ok ? null : resultado.mensagem },
    });
    return resultado;
  }

  private criarContexto(lojaId: string, conector: Conector, credenciais: Record<string, string>, unidade = ''): CtxConector {
    const registrar = async (c: ChamadaRegistrada) => {
      await this.prisma.chamadaConector.create({ data: c });
    };
    const ctx: CtxConector = {
      lojaId,
      credenciais,
      urlPublica: this.config.urlPublica,
      http: criarClienteHttp({
        lojaId,
        plataforma: conector.id,
        ritmo: conector.ritmo,
        ...(conector.timeoutMs ? { timeoutMs: conector.timeoutMs } : {}),
        verificarDestino: (url) => verificarDestino(url),
        registrar,
      }),
      salvarCredenciais: async (novas) => {
        const { cifrado, iv } = cifrar(JSON.stringify({ ...ctx.credenciais, ...novas }), this.config.chaveMestra);
        await this.prisma.integracao.update({ where: { lojaId }, data: { credenciaisCifradas: paraBytes(cifrado), iv: paraBytes(iv) } });
      },
      // Catálogo da Kentro (enviado pela extensão, não há leitura ao vivo sem token) e o de banco de dados
      // (lento demais ao vivo): o conector lê a cópia.
      ...(conector.id === 'kentro' || conector.sincronizacao ? { catalogoLocal: this.catalogoKentro.leitor(lojaId, unidade) } : {}),
      ...(conector.banco
        ? { banco: this.abrirBanco({ lojaId, plataforma: conector.id, motor: conector.banco.motor, bancoPadrao: conector.banco.bancoPadrao, credenciais, registrar }) }
        : {}),
    };
    return ctx;
  }

  private async credenciaisGravadas(lojaId: string, plataforma: string): Promise<Record<string, string> | null> {
    const linha = await this.prisma.integracao.findUnique({ where: { lojaId } });
    if (!linha || linha.plataforma !== plataforma) return null;
    return this.decifrarCredenciais(linha.credenciaisCifradas, linha.iv);
  }

  private decifrarCredenciais(cifrado: Uint8Array, iv: Uint8Array): Record<string, string> {
    return JSON.parse(decifrar(Buffer.from(cifrado), Buffer.from(iv), this.config.chaveMestra));
  }
}
