import { Injectable } from '@nestjs/common';
import { ItemCarrinho, Prisma, Sessao as SessaoBanco } from '@prisma/client';
import { CatalogoService } from '../catalogo/catalogo.service';
import { ErroApi } from '../comum/erros';
import { PrismaService } from '../comum/prisma.service';
import { ErroConector, NaoEncontrado } from '../conectores/nucleo/erros';
import { Produto, SituacaoPedido } from '../contratos/modelo';
import { ConfigLojaService } from '../config-loja/config-loja.service';
import { IntegracoesService } from '../integracoes/integracoes.service';
import { arredondar, calcularTotais, freteDaRegra, moeda, unidade } from './calculo';
import { FinalizarDto, ItemPedidoDto } from './dto';
import { SessoesService, totemIndisponivel } from './sessoes.service';
import { ClientesService } from './clientes.service';
import { cpfValido } from './cpf';
import { precosVisiveis, sessaoSemPreco } from './sem-preco';
import { Checkout, Cliente, DadosEntrega, FiltroLink, PedidoNaLoja, SessaoCompleta, SessaoPublica } from './tipos';

export const MAX_QUANTIDADE = 999;
const MAX_ITENS = 100;

/** Item já revalidado na plataforma, pronto para gravar. */
export interface ItemRevalidado {
  produtoId: string;
  variacaoId: string; // '' = produto simples
  sku: string;
  nome: string;
  variacaoNome: string | null;
  imagem: string | null;
  unidade: string;
  precoUnitario: number;
  quantidade: number;
  m2: number | null;
}

const chave = (produtoId: string, variacaoId: string | null | undefined) => `${produtoId}|${variacaoId ?? ''}`;
const nomeCompleto = (i: { nome: string; variacaoNome: string | null }) => (i.variacaoNome ? `${i.nome} (${i.variacaoNome})` : i.nome);

interface Diferenca {
  sku: string;
  nome: string;
  antes: { preco: number; quantidade: number };
  /** null = saiu do carrinho (indisponível) */
  depois: { preco: number; quantidade: number } | null;
}

const ROTULOS_ENTREGA: Record<string, string> = {
  nome: 'Nome',
  telefone: 'Telefone',
  estado: 'UF',
  cidade: 'Cidade',
  bairro: 'Bairro',
  rua: 'Rua',
  numero: 'Número',
};

const texto = (valor: unknown, max: number) => String(valor ?? '').trim().slice(0, max);

/** Endereço de entrega validado (mesmas regras da demo). */
export function validarEntrega(e: Record<string, unknown> | undefined): DadosEntrega {
  const dados: DadosEntrega = {
    nome: texto(e?.nome, 120),
    telefone: texto(e?.telefone, 30),
    cep: String(e?.cep ?? '').replace(/\D/g, '').slice(0, 8),
    estado: texto(e?.estado, 2).toUpperCase(),
    cidade: texto(e?.cidade, 80),
    bairro: texto(e?.bairro, 80),
    rua: texto(e?.rua, 120),
    numero: texto(e?.numero, 20),
    complemento: texto(e?.complemento, 80),
    referencia: texto(e?.referencia, 160),
  };
  const faltando = Object.keys(ROTULOS_ENTREGA)
    .filter((k) => !dados[k as keyof DadosEntrega])
    .map((k) => ROTULOS_ENTREGA[k]);
  if (dados.cep.length !== 8) faltando.unshift('CEP');
  if (faltando.length) throw new ErroApi(400, 'ENTRADA_INVALIDA', `Preencha: ${faltando.join(', ')}.`);
  dados.cep = `${dados.cep.slice(0, 5)}-${dados.cep.slice(5)}`;
  return dados;
}


export const pedidoJaEnviado = () => new ErroApi(409, 'PEDIDO_JA_ENVIADO', 'Seu pedido já foi enviado ao atendente.');

@Injectable()
export class CarrinhoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessoes: SessoesService,
    private readonly catalogo: CatalogoService,
    private readonly configLoja: ConfigLojaService,
    private readonly clientes: ClientesService,
    private readonly integracoes: IntegracoesService,
  ) {}

  /** Ações depois da finalização (ex.: aviso para a Kentro). Falha numa delas não desfaz o pedido. */
  private readonly aoFinalizar: Array<(sessao: SessaoCompleta, lojaId: string) => Promise<void>> = [];

  registrarAoFinalizar(acao: (sessao: SessaoCompleta, lojaId: string) => Promise<void>): void {
    this.aoFinalizar.push(acao);
  }

  /**
   * Substitui o carrinho. Preço, nome e estoque vêm sempre da plataforma, nunca do navegador.
   * Só o que mudou é consultado de novo; nada é gravado se a plataforma falhar no meio.
   */
  async definir(token: string, pedidos: ItemPedidoDto[]): Promise<{ sessao: SessaoPublica; avisos: string[] }> {
    const sessao = await this.sessoes.porToken(token);
    const avisos = await this.definirNaSessao(sessao, pedidos, 'cliente');
    return { sessao: await this.sessoes.publica(sessao.id, sessao), avisos };
  }

  /**
   * Carrinho pronto ou ajuste feito pelo atendente (ou pela assistente de IA): não marca o link como aberto e não
   * aplica o filtro do link.
   */
  async definirPeloAtendente(
    lojaId: string,
    sessaoId: string,
    pedidos: ItemPedidoDto[],
    autor: 'atendente' | 'ia' = 'atendente',
  ): Promise<{ sessao: SessaoCompleta; avisos: string[] }> {
    const sessao = await this.prisma.sessao.findFirst({ where: { id: sessaoId, lojaId } });
    if (!sessao) throw new ErroApi(404, 'SEM_SESSAO', 'Link não encontrado neste atendimento.');
    const avisos = await this.definirNaSessao(sessao, pedidos, autor);
    return { sessao: await this.sessoes.completa(sessao.id), avisos };
  }

  /** O atendente soma itens ao carrinho do link aberto (o cliente continua com o mesmo link e o que já escolheu). */
  async adicionarPeloAtendente(
    lojaId: string,
    sessaoId: string,
    novos: ItemPedidoDto[],
    autor: 'atendente' | 'ia' = 'atendente',
  ): Promise<{ sessao: SessaoCompleta; avisos: string[] }> {
    const existentes = await this.prisma.itemCarrinho.findMany({ where: { sessaoId, sessao: { lojaId } } });
    const atuais: ItemPedidoDto[] = existentes.map((i) => ({ produtoId: i.produtoId, ...(i.variacaoId ? { variacaoId: i.variacaoId } : {}), quantidade: i.quantidade }));
    // definirNaSessao soma as linhas repetidas (mesmo produto e variação), até o máximo por item.
    return this.definirPeloAtendente(lojaId, sessaoId, [...atuais, ...novos], autor);
  }

  private async definirNaSessao(sessao: SessaoBanco, pedidos: ItemPedidoDto[], autor: 'cliente' | 'atendente' | 'ia'): Promise<string[]> {
    if (sessao.status !== 'link_enviado' && sessao.status !== 'navegando') throw pedidoJaEnviado();
    // O filtro do link é só a vitrine inicial: o cliente pode pôr no carrinho qualquer produto da loja.
    const aceitaSemPreco = !precosVisiveis(sessao, (await this.configLoja.obter(sessao.lojaId)).mostrarPrecos);

    const desejados = new Map<string, { produtoId: string; variacaoId: string; quantidade: number }>();
    for (const p of pedidos) {
      if (p.quantidade <= 0) continue;
      const k = chave(p.produtoId, p.variacaoId);
      const atual = desejados.get(k)?.quantidade ?? 0;
      desejados.set(k, { produtoId: p.produtoId, variacaoId: p.variacaoId ?? '', quantidade: Math.min(atual + p.quantidade, MAX_QUANTIDADE) });
    }
    if (desejados.size > MAX_ITENS) throw new ErroApi(400, 'ENTRADA_INVALIDA', `O carrinho aceita até ${MAX_ITENS} produtos diferentes.`);

    const existentes = await this.prisma.itemCarrinho.findMany({ where: { sessaoId: sessao.id } });
    const porChave = new Map(existentes.map((i) => [chave(i.produtoId, i.variacaoId), i]));
    const avisos: string[] = [];
    const finais: ItemRevalidado[] = [];
    const cache = new Map<string, Promise<Produto | null>>();
    // Uma consulta para todos os produtos que mudaram, em vez de uma por item.
    const mudaram = [...desejados].filter(([k, d]) => porChave.get(k)?.quantidade !== d.quantidade).map(([, d]) => d.produtoId);
    await this.preCarregar(sessao.lojaId, mudaram, cache, false, sessao.unidadeId);

    for (const [k, desejado] of desejados) {
      const existente = porChave.get(k);
      if (existente && existente.quantidade === desejado.quantidade) {
        finais.push(daLinha(existente));
        continue;
      }
      const item = await this.revalidarItem(sessao.lojaId, desejado, cache, avisos, existente, aceitaSemPreco, sessao.unidadeId);
      if (item) finais.push(item);
    }

    await this.gravar(sessao, existentes, finais, autor);
    return avisos;
  }

  /** Vários produtos numa consulta só (quando a plataforma deixa). fresco = sem cache: preço e estoque de agora. */
  private async preCarregar(lojaId: string, ids: string[], cache: Map<string, Promise<Produto | null>>, fresco = false, unidadeId: string | null = null): Promise<void> {
    const faltam = [...new Set(ids)].filter((id) => !cache.has(id));
    if (!faltam.length) return;
    const mapa = await this.catalogo.obterVarios(lojaId, faltam, { fresco, unidadeId });
    for (const id of faltam) cache.set(id, Promise.resolve(mapa.get(id) ?? null));
  }

  /** Produto da plataforma, uma consulta por produto na mesma operação. Inexistente = null. */
  private carregar(lojaId: string, produtoId: string, cache: Map<string, Promise<Produto | null>>, unidadeId: string | null = null): Promise<Produto | null> {
    let promessa = cache.get(produtoId);
    if (!promessa) {
      promessa = this.catalogo.obterProduto(lojaId, produtoId, unidadeId).catch((e: unknown) => {
        if (e instanceof NaoEncontrado) return null;
        throw e;
      });
      cache.set(produtoId, promessa);
    }
    return promessa;
  }

  /** Grava o carrinho revalidado (apaga o que saiu, atualiza o que mudou, totais e atividade) numa transação. */
  private async gravar(
    sessao: { id: string; status: string; abertaEm: Date | null },
    existentes: ItemCarrinho[],
    finais: ItemRevalidado[],
    autor: 'cliente' | 'atendente' | 'ia' | 'sistema',
  ): Promise<void> {
    const porChave = new Map(existentes.map((i) => [chave(i.produtoId, i.variacaoId), i]));
    await this.prisma.$transaction(async (tx) => {
      const ficam = new Set(finais.map((i) => chave(i.produtoId, i.variacaoId)));
      await tx.itemCarrinho.deleteMany({
        where: { sessaoId: sessao.id, id: { in: existentes.filter((e) => !ficam.has(chave(e.produtoId, e.variacaoId))).map((e) => e.id) } },
      });
      for (const item of finais) {
        const anterior = porChave.get(chave(item.produtoId, item.variacaoId));
        if (anterior && anterior.quantidade === item.quantidade && Number(anterior.precoUnitario) === item.precoUnitario) continue;
        await tx.itemCarrinho.upsert({
          where: { sessaoId_produtoId_variacaoId: { sessaoId: sessao.id, produtoId: item.produtoId, variacaoId: item.variacaoId } },
          create: { sessaoId: sessao.id, ...item, revalidadoEm: new Date() },
          update: { ...item, revalidadoEm: new Date() },
        });
      }
      await tx.sessao.update({
        where: { id: sessao.id },
        data: {
          totais: calcularTotais(finais, null) as unknown as Prisma.InputJsonValue,
          // Só o cliente mexendo no carrinho conta como "abriu o link".
          ...(autor === 'cliente' && sessao.status === 'link_enviado' ? { status: 'navegando', abertaEm: sessao.abertaEm ?? new Date() } : {}),
        },
      });
      for (const texto of mudancas(existentes, finais)) {
        const prefixo = autor === 'atendente' ? 'Atendente — ' : autor === 'ia' ? 'Assistente de IA — ' : '';
        await this.sessoes.registrar(sessao.id, 'carrinho', `${prefixo}${texto}`, autor, tx);
      }
    });
  }

  /** Cotação do frete pela regra da loja (sem consulta externa nesta fase). */
  async cotarFrete(token: string, cep: string): Promise<{ titulo: string; valor: number | null; prazo?: string }> {
    const sessao = await this.sessoes.porToken(token);
    if (cep.replace(/\D/g, '').length !== 8) throw new ErroApi(400, 'ENTRADA_INVALIDA', 'CEP inválido.');
    const config = await this.configLoja.obter(sessao.lojaId);
    const totais = sessao.totais as unknown as { subtotal?: number } | null;
    return freteDaRegra(config.frete, totais?.subtotal ?? 0);
  }

  /**
   * Finaliza: revalida TODOS os itens. Se preço, estoque ou disponibilidade mudou, grava o carrinho novo e
   * responde 409 PRECOS_ALTERADOS com as diferenças; o cliente confirma finalizando de novo.
   */
  async finalizar(token: string, dto: FinalizarDto): Promise<SessaoPublica> {
    const sessao = await this.sessoes.porToken(token);
    await this.finalizarSessao(sessao, dto, 'cliente');
    return this.sessoes.publica(sessao.id, sessao);
  }

  /**
   * O atendente fecha o pedido pelo painel, sem o cliente passar pelo checkout: mesmas regras (preço e estoque
   * de agora, frete da loja, pedido na plataforma). O aviso para a IA da Kentro não sai: o atendente já está na conversa.
   */
  async finalizarPeloAtendente(lojaId: string, sessaoId: string, dto: FinalizarDto, atendente = ''): Promise<SessaoCompleta> {
    const sessao = await this.prisma.sessao.findFirst({ where: { id: sessaoId, lojaId } });
    if (!sessao) throw new ErroApi(404, 'SEM_SESSAO', 'Link não encontrado neste atendimento.');
    await this.finalizarSessao(sessao, dto, 'atendente', atendente);
    return this.sessoes.completa(sessao.id);
  }

  private async finalizarSessao(sessao: SessaoBanco, dto: FinalizarDto, autor: 'cliente' | 'atendente', atendente = ''): Promise<void> {
    if (sessao.status !== 'link_enviado' && sessao.status !== 'navegando') {
      throw autor === 'cliente' ? pedidoJaEnviado() : new ErroApi(409, 'PEDIDO_JA_ENVIADO', 'Este pedido já foi finalizado.');
    }
    const config = await this.configLoja.obter(sessao.lojaId);
    const observacoes = texto(dto.observacoes, 500);
    // Totem da loja física: retirada sempre na loja do totem (decidida aqui, não pelo navegador) e pagamento no caixa.
    const totem = await this.sessoes.totemDaSessao(sessao);
    if (totem && !totem.disponivel) throw totemIndisponivel();
    const nomeNoTotem = totem ? texto(dto.nome, 60) : '';
    if (totem && !nomeNoTotem) throw new ErroApi(400, 'ENTRADA_INVALIDA', 'Informe o seu nome para chamarmos você no caixa.');

    let checkout: Checkout;
    if (totem) {
      checkout = { tipo: 'retirada', loja: totem.loja!, observacoes };
    } else if (dto.tipo === 'entrega') {
      if (!config.entrega.habilitada) throw new ErroApi(400, 'ENTRADA_INVALIDA', 'Esta loja não faz entrega.');
      checkout = { tipo: 'entrega', entrega: validarEntrega(dto.entrega), observacoes };
    } else {
      if (!config.retirada.habilitada) throw new ErroApi(400, 'ENTRADA_INVALIDA', 'Esta loja não faz retirada.');
      const loja = config.lojasRetirada.find((l) => l.id === dto.lojaRetiradaId);
      if (!loja) throw new ErroApi(400, 'ENTRADA_INVALIDA', 'Escolha uma das lojas para retirada.');
      checkout = { tipo: 'retirada', loja, observacoes };
    }

    // Pedido criado na loja (ex.: Nuvemshop): a plataforma exige o e-mail do comprador.
    // Pedido no sistema da loja pago ao receber (ex.: ERP da farmácia): no lugar do e-mail, a forma de pagamento.
    // Pedido de orçamento (link sem preço) segue para o atendente: o checkout da loja mostraria os valores.
    const pedidoNaLoja = precosVisiveis(sessao, config.mostrarPrecos) ? await this.integracoes.pedidoNaPlataforma(sessao.lojaId, config.modoPedido) : null;
    // No totem não há atendente para fechar a venda: o pedido tem de entrar no sistema da loja, pago no caixa.
    if (totem && !pedidoNaLoja?.pagamentoNaEntrega) throw totemIndisponivel();
    const email = texto(dto.email, 120) || (sessao.cliente as unknown as Cliente).email || '';
    if (pedidoNaLoja && !pedidoNaLoja.pagamentoNaEntrega && !email) throw new ErroApi(400, 'ENTRADA_INVALIDA', 'Informe o seu e-mail para receber o pedido.');
    if (pedidoNaLoja?.pagamentoNaEntrega && !dto.pagamento) throw new ErroApi(400, 'ENTRADA_INVALIDA', 'Escolha a forma de pagamento.');

    const existentes = await this.prisma.itemCarrinho.findMany({ where: { sessaoId: sessao.id }, orderBy: { revalidadoEm: 'asc' } });
    if (!existentes.length) throw new ErroApi(400, 'ENTRADA_INVALIDA', 'O carrinho está vazio.');

    const cache = new Map<string, Promise<Produto | null>>();
    // Finalizar vale o preço e o estoque de agora: lê de novo, sem cache, numa consulta só.
    await this.preCarregar(sessao.lojaId, existentes.map((e) => e.produtoId), cache, true, sessao.unidadeId);
    const finais: ItemRevalidado[] = [];
    const diferencas: Diferenca[] = [];
    for (const existente of existentes) {
      const antes = daLinha(existente);
      const novo = await this.revalidarItem(sessao.lojaId, antes, cache, [], antes, !precosVisiveis(sessao, config.mostrarPrecos), sessao.unidadeId);
      if (novo) finais.push(novo);
      if (!novo || novo.precoUnitario !== antes.precoUnitario || novo.quantidade !== antes.quantidade) {
        diferencas.push({
          sku: antes.sku,
          nome: nomeCompleto(antes),
          antes: { preco: antes.precoUnitario, quantidade: antes.quantidade },
          depois: novo ? { preco: novo.precoUnitario, quantidade: novo.quantidade } : null,
        });
      }
    }

    if (diferencas.length) {
      await this.gravar(sessao, existentes, finais, 'sistema');
      const mostrar = precosVisiveis(sessao, config.mostrarPrecos);
      // Sem preço, o cliente só precisa saber do que ele percebe: quantidade limitada e produto que saiu.
      const visiveis = mostrar
        ? diferencas
        : diferencas
            .filter((d) => !d.depois || d.depois.quantidade !== d.antes.quantidade)
            .map((d) => ({ sku: d.sku, nome: d.nome, antes: { quantidade: d.antes.quantidade }, depois: d.depois && { quantidade: d.depois.quantidade } }));
      if (visiveis.length) {
        const publica = await this.sessoes.publica(sessao.id, sessao);
        throw new ErroApi(
          409,
          'PRECOS_ALTERADOS',
          mostrar
            ? 'Alguns preços ou quantidades mudaram desde que você montou o carrinho. Confira e confirme.'
            : 'Alguns itens mudaram desde que você montou o carrinho. Confira e confirme.',
          { diferencas: visiveis, sessao: mostrar ? publica : sessaoSemPreco(publica) },
        );
      }
    }

    const subtotal = calcularTotais(finais, null).subtotal;
    const frete = checkout.tipo === 'entrega' ? freteDaRegra(config.frete, subtotal).valor : 0;
    const totais = calcularTotais(finais, frete);
    if (pedidoNaLoja?.pagamentoNaEntrega && dto.pagamento) {
      // No totem o troco é com o caixa.
      const trocoPara = !totem && dto.pagamento.forma === 'dinheiro' && dto.pagamento.trocoPara ? arredondar(dto.pagamento.trocoPara) : 0;
      if (trocoPara && trocoPara < totais.total) {
        throw new ErroApi(400, 'ENTRADA_INVALIDA', `O troco precisa ser para um valor igual ou maior que o total (${moeda(totais.total)}).`);
      }
      checkout.pagamento = { forma: dto.pagamento.forma, ...(trocoPara > totais.total ? { trocoPara } : {}) };
    }
    // CPF na nota (cupom fiscal): só o que o cliente digitou; em branco, o pedido vai sem identificação.
    const cpf = pedidoNaLoja?.pagamentoNaEntrega ? String(dto.cpf ?? '').replace(/\D/g, '') : '';
    if (cpf && !cpfValido(cpf)) throw new ErroApi(400, 'ENTRADA_INVALIDA', 'Confira o CPF ou deixe o campo em branco.');
    if (cpf) checkout.cpf = cpf;
    // Nome e telefone do checkout valem para o pedido; o resto do pré-cadastro (e-mail, documento) continua.
    const clienteAntes = sessao.cliente as unknown as Cliente;
    const { endereco: _enderecoDoContato, ...semEndereco } = clienteAntes;
    const doCheckout: Cliente = totem
      ? { nome: nomeNoTotem, telefone: '' }
      : checkout.tipo === 'entrega'
        ? { ...semEndereco, nome: checkout.entrega.nome, telefone: checkout.entrega.telefone }
        : clienteAntes;
    const comEmail: Cliente = email ? { ...doCheckout, email } : doCheckout;
    // No pedido direto no sistema da loja, o documento é o CPF na nota (o do pré-cadastro da Kentro não vale como pedido de nota).
    const { documento: _documentoDoContato, ...semDocumento } = comEmail;
    const cliente: Cliente = pedidoNaLoja?.pagamentoNaEntrega ? (cpf ? { ...semDocumento, documento: cpf } : semDocumento) : comEmail;
    await this.prisma.$transaction(async (tx) => {
      await tx.sessao.update({
        where: { id: sessao.id },
        data: {
          status: 'finalizado',
          finalizadaEm: new Date(),
          finalizadaPor: autor,
          finalizadaPorNome: autor === 'atendente' ? atendente.trim().slice(0, 120) : '',
          checkout: checkout as unknown as Prisma.InputJsonValue,
          cliente: cliente as unknown as Prisma.InputJsonValue,
          totais: totais as unknown as Prisma.InputJsonValue,
        },
      });
      const quem = totem
        ? `${nomeNoTotem} finalizou o pedido no totem ${totem.nome}`
        : autor === 'cliente'
          ? 'Cliente finalizou o pedido'
          : `${atendente || 'Atendente'} finalizou o pedido pelo painel`;
      await this.sessoes.registrar(sessao.id, 'finalizou', `${quem} (${checkout.tipo}) — ${moeda(totais.total)}`, autor, tx);
    });

    let completa = await this.sessoes.completa(sessao.id);
    // Histórico pelo telefone original (o da Kentro); o do checkout só se não houver. No totem não há telefone.
    if (!totem) await this.clientes.registrarFinalizacao(sessao.lojaId, clienteAntes.telefone, completa).catch(() => undefined);
    if (pedidoNaLoja) completa = await this.criarNaPlataforma(sessao.lojaId, completa, totem?.nome);
    if (totem && !completa.pedido) await this.desfazerNoTotem(sessao.id);
    // O aviso para a IA da Kentro vai para a conversa: o totem não tem.
    if (autor === 'cliente' && !totem) for (const acao of this.aoFinalizar) await acao(completa, sessao.lojaId).catch(() => undefined);
  }

  /**
   * O sistema da loja não aceitou o pedido do totem: sem atendente para fechar a venda, a compra volta a ficar aberta
   * (o carrinho continua) e o cliente tenta de novo ou chama alguém.
   */
  private async desfazerNoTotem(sessaoId: string): Promise<never> {
    await this.prisma.sessao.update({
      where: { id: sessaoId },
      data: { status: 'navegando', finalizadaEm: null, finalizadaPor: null, finalizadaPorNome: '', checkout: Prisma.DbNull },
    });
    throw new ErroApi(502, 'PEDIDO_NAO_REGISTRADO', 'Não conseguimos registrar o seu pedido agora. Tente de novo ou chame um atendente.');
  }

  /** O pedido que a finalização criou na plataforma, com o conector e o contexto para falar com ela. */
  private async pedidoDaSessao(lojaId: string, sessaoId: string) {
    const sessao = await this.prisma.sessao.findFirst({ where: { id: sessaoId, lojaId }, select: { id: true, pedido: true, unidadeId: true } });
    if (!sessao) throw new ErroApi(404, 'SEM_SESSAO', 'Link não encontrado neste atendimento.');
    const pedido = (sessao.pedido as unknown as PedidoNaLoja | null) ?? null;
    if (!pedido) throw new ErroApi(409, 'SEM_PEDIDO', 'Este atendimento não tem pedido criado na loja.');
    // O pedido é da unidade em que foi criado (o código dele só existe no ERP daquela filial).
    const { conector, ctx } = await this.integracoes.contexto(lojaId, pedido.unidadeId ?? sessao.unidadeId, { exata: !!pedido.unidadeId });
    return { sessao, pedido, conector, ctx };
  }

  private async gravarSituacao(sessaoId: string, pedido: PedidoNaLoja, situacao: SituacaoPedido, evento: string | null): Promise<void> {
    const novo: PedidoNaLoja = {
      ...pedido,
      status: situacao.status,
      descricao: situacao.descricao,
      cancelavel: situacao.cancelavel,
      ...(situacao.pago ? { pago: situacao.pago } : {}),
      atualizadoEm: new Date().toISOString(),
    };
    await this.prisma.$transaction(async (tx) => {
      await tx.sessao.update({ where: { id: sessaoId }, data: { pedido: novo as unknown as Prisma.InputJsonValue } });
      if (evento) await this.sessoes.registrar(sessaoId, 'pedido', evento, 'sistema', tx);
    });
  }

  /** Lê a situação do pedido na plataforma (ex.: em separação na loja). Mudou = fica na atividade. */
  async atualizarPedido(lojaId: string, sessaoId: string): Promise<SessaoCompleta> {
    const { sessao, pedido, conector, ctx } = await this.pedidoDaSessao(lojaId, sessaoId);
    if (!conector.situacaoPedido) throw new ErroApi(409, 'SEM_ACOMPANHAMENTO', `A ${conector.nome} não informa a situação do pedido.`);
    const situacao = await conector.situacaoPedido(ctx, pedido.idExterno);
    const mudou = situacao.status !== pedido.status;
    await this.gravarSituacao(sessao.id, pedido, situacao, mudou ? `Pedido nº ${pedido.numero} na loja: ${situacao.descricao}` : null);
    return this.sessoes.completa(sessao.id);
  }

  /**
   * Cancela o pedido na plataforma, enquanto ela ainda deixa (no ERP: antes de a loja começar a separar e de passar
   * pelo caixa). `motivo` substitui o texto da atividade (ex.: o cancelamento automático do totem).
   */
  async cancelarPedido(lojaId: string, sessaoId: string, atendente = '', motivo = ''): Promise<SessaoCompleta> {
    const { sessao, pedido, conector, ctx } = await this.pedidoDaSessao(lojaId, sessaoId);
    if (!conector.cancelarPedido) throw new ErroApi(409, 'SEM_CANCELAMENTO', `O cancelamento é feito direto na ${conector.nome}.`);
    const situacao = await conector.cancelarPedido(ctx, pedido.idExterno);
    await this.gravarSituacao(sessao.id, pedido, situacao, motivo || `Pedido nº ${pedido.numero} cancelado na loja${atendente ? ` por ${atendente}` : ''}`);
    return this.sessoes.completa(sessao.id);
  }

  /**
   * Cria o pedido na plataforma (ex.: rascunho com link de pagamento na Nuvemshop). Falha não desfaz a finalização:
   * o pedido segue para o atendente, com o motivo na atividade.
   */
  private async criarNaPlataforma(lojaId: string, completa: SessaoCompleta, totem?: string): Promise<SessaoCompleta> {
    const checkout = completa.checkout!;
    try {
      const { conector, ctx, unidade } = await this.integracoes.contexto(lojaId, completa.unidadeId);
      const criado: PedidoNaLoja = await conector.criarPedido!(ctx, {
        cliente: { nome: completa.cliente.nome, telefone: completa.cliente.telefone, email: completa.cliente.email, documento: completa.cliente.documento },
        entrega:
          checkout.tipo === 'entrega'
            ? { tipo: 'entrega', endereco: { ...checkout.entrega, complemento: checkout.entrega.complemento || undefined, referencia: checkout.entrega.referencia || undefined } }
            : { tipo: 'retirada', lojaRetiradaId: checkout.loja.id },
        itens: completa.itens.map((i) => ({
          produtoId: i.produtoId,
          variacaoId: i.variacaoId ?? undefined,
          sku: i.sku,
          nome: nomeCompleto(i),
          quantidade: i.quantidade,
          precoUnitario: i.precoUnitario,
        })),
        ...(checkout.tipo === 'entrega' && completa.totais.frete !== null ? { frete: { titulo: 'Frete', valor: completa.totais.frete } } : {}),
        ...(completa.totais.desconto > 0 ? { desconto: { valor: completa.totais.desconto, motivo: 'Desconto do atendimento' } } : {}),
        ...(checkout.pagamento ? { pagamento: checkout.pagamento } : {}),
        observacoes: [checkout.observacoes, checkout.tipo === 'retirada' && !totem ? `Retirada em ${checkout.loja.nome} — ${checkout.loja.endereco}` : '']
          .filter(Boolean)
          .join('\n'),
        ...(totem ? { totem } : {}),
        referenciaExterna: completa.id,
      });
      const comUnidade: PedidoNaLoja = unidade ? { ...criado, unidadeId: unidade } : criado;
      const pedido: PedidoNaLoja = conector.situacaoPedido ? { ...comUnidade, acompanhar: true, cancelavel: !!conector.cancelarPedido } : comUnidade;
      await this.prisma.$transaction(async (tx) => {
        await tx.sessao.update({ where: { id: completa.id }, data: { status: 'pedido_criado', pedido: pedido as unknown as Prisma.InputJsonValue } });
        const link = pedido.url ? ', com link de pagamento para o cliente' : '';
        await this.sessoes.registrar(completa.id, 'pedido', `Pedido nº ${pedido.numero} criado na ${conector.nome}${link}`, 'sistema', tx);
      });
      return this.sessoes.completa(completa.id);
    } catch (e) {
      const motivo = e instanceof ErroConector ? e.message : 'erro inesperado.';
      const depois = totem ? 'O cliente pode tentar de novo no totem.' : 'O atendente fecha a venda.';
      await this.sessoes.registrar(completa.id, 'pedido', `Não foi possível criar o pedido na loja (${motivo}) ${depois}`, 'sistema').catch(() => undefined);
      return this.sessoes.completa(completa.id);
    }
  }

  /** Revalida um item na plataforma. Devolve null (com aviso) se não puder ser vendido. */
  async revalidarItem(
    lojaId: string,
    desejado: { produtoId: string; variacaoId: string; quantidade: number },
    cache: Map<string, Promise<Produto | null>>,
    avisos: string[],
    conhecido?: { nome: string; variacaoNome: string | null },
    /** Link sem preço (lista para orçamento): produto disponível sem preço cadastrado pode entrar. */
    aceitaSemPreco = false,
    /** Loja com unidades (filiais): o catálogo da unidade do atendimento. */
    unidadeId: string | null = null,
  ): Promise<ItemRevalidado | null> {
    const produto = await this.carregar(lojaId, desejado.produtoId, cache, unidadeId);
    if (!produto) {
      avisos.push(conhecido ? `${nomeCompleto(conhecido)} não está mais disponível.` : 'Um produto do carrinho não está mais disponível.');
      return null;
    }

    let variacao = null;
    // Variação informada para produto sem variações (pedido anterior da plataforma, que sempre tem uma variante):
    // vale o produto simples.
    const variacaoId = produto.variacoes.length ? desejado.variacaoId : '';
    if (variacaoId) {
      variacao = produto.variacoes.find((v) => v.id === variacaoId) ?? null;
      if (!variacao) {
        avisos.push(`A opção escolhida de ${produto.nome} não existe mais.`);
        return null;
      }
    } else if (produto.variacoes.length) {
      avisos.push(`Escolha a opção de ${produto.nome}.`);
      return null;
    }

    const fonte = variacao ?? produto;
    const nome = { nome: produto.nome, variacaoNome: variacao?.nome ?? null };
    if (!fonte.disponivel || (!(fonte.preco > 0) && !aceitaSemPreco)) {
      avisos.push(`${nomeCompleto(nome)} não está mais disponível.`);
      return null;
    }
    let quantidade = desejado.quantidade;
    if (fonte.estoque !== null && quantidade > fonte.estoque) {
      quantidade = Math.max(0, fonte.estoque);
      if (!quantidade) {
        avisos.push(`${nomeCompleto(nome)} não está mais disponível.`);
        return null;
      }
      avisos.push(`Só temos ${quantidade} ${unidade(produto.unidade, quantidade)} de ${nomeCompleto(nome)}.`);
    }
    const m2PorUnidade = produto.regras?.m2PorUnidade;
    return {
      produtoId: desejado.produtoId,
      variacaoId,
      sku: fonte.sku,
      nome: produto.nome,
      variacaoNome: variacao?.nome ?? null,
      imagem: variacao?.imagem ?? produto.imagens[0] ?? null,
      unidade: produto.unidade,
      precoUnitario: fonte.preco,
      quantidade,
      m2: m2PorUnidade ? arredondar(m2PorUnidade * quantidade) : null,
    };
  }
}

export function daLinha(i: ItemCarrinho): ItemRevalidado {
  return {
    produtoId: i.produtoId,
    variacaoId: i.variacaoId,
    sku: i.sku,
    nome: i.nome,
    variacaoNome: i.variacaoNome,
    imagem: i.imagem,
    unidade: i.unidade,
    precoUnitario: Number(i.precoUnitario),
    quantidade: i.quantidade,
    m2: i.m2,
  };
}

/** Textos da atividade: o que o cliente adicionou, alterou e removeu. */
function mudancas(antes: ItemCarrinho[], depois: ItemRevalidado[]): string[] {
  const anteriores = new Map(antes.map((i) => [chave(i.produtoId, i.variacaoId), i]));
  const textos: string[] = [];
  for (const item of depois) {
    const k = chave(item.produtoId, item.variacaoId);
    const velho = anteriores.get(k);
    if (!velho) textos.push(`Adicionou ${item.quantidade} ${unidade(item.unidade, item.quantidade)} de ${nomeCompleto(item)}`);
    else if (velho.quantidade !== item.quantidade) textos.push(`Alterou ${nomeCompleto(item)}: ${velho.quantidade} → ${item.quantidade}`);
    anteriores.delete(k);
  }
  for (const removido of anteriores.values()) textos.push(`Removeu ${nomeCompleto(removido)}`);
  return textos;
}
