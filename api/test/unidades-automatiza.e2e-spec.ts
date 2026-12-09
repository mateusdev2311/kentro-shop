import { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { conectorAutomatizaApi } from '../src/conectores/automatiza/automatiza-api.conector';
import { Conector, CtxConector, RequisicaoConector, RespostaConector } from '../src/conectores/nucleo/conector';
import { CredencialInvalida, NaoEncontrado } from '../src/conectores/nucleo/erros';
import { criarAppDeTeste } from './app';
import { conectorFalso } from './conectores/conector-falso';
import { limparBanco } from './limpar';

// Rede de farmácias na API da Automatiza com duas filiais (um CNPJ e uma chave cada): cada filial tem o seu catálogo,
// o atendente (ou, sem ele, a fila) da Kentro escolhe a filial do atendimento e o pedido vai para o CNPJ dela. API falsa, respostas sintéticas.

const prisma = new PrismaClient();
let ipSeq = 0;

const CNPJ_CENTRO = '11222333000181';
const CNPJ_BAIRRO = '11444777000161';
const CHAVE_CENTRO = '3f2b8c1e-9d4a-4e7b-a1c2-5d6e7f8a9b0c';
const CHAVE_BAIRRO = '9a8b7c6d-1111-2222-3333-444455556666';
const CHAVES: Record<string, string> = { [CNPJ_CENTRO]: CHAVE_CENTRO, [CNPJ_BAIRRO]: CHAVE_BAIRRO };

const produto = (codigo: number, estoque: number, precoVenda: number) => ({
  codigo,
  ean: `78900000${codigo}`,
  descricao: `PRODUTO ${codigo}`,
  descricaoLaboratorio: 'LAB',
  descricaoGrupoPrincipal: 'MEDICAMENTOS',
  descricaoSubgrupo: 'ANALGESICOS',
  precoVenda,
  precoVendaPromocao: 0,
  descontoMonetario: 0,
  estoque,
  controleEspecial: false,
  situacao: 'ATIVO',
});

/** Catálogo de cada filial: o mesmo produto 1 com estoque e preço diferentes; o 2 só no bairro. */
const CATALOGOS: Record<string, unknown[]> = {
  [CNPJ_CENTRO]: [produto(1, 5, 10)],
  [CNPJ_BAIRRO]: [produto(1, 2, 12), produto(2, 3, 20)],
};

interface Chamada {
  metodo: string;
  caminho: string;
  cnpj: string;
  corpo?: unknown;
}
const chamadas: Chamada[] = [];

const apiFalsa: CtxConector['http'] = {
  async requisitar(req: RequisicaoConector): Promise<RespostaConector> {
    const url = new URL(req.url);
    const cnpj = req.cabecalhos?.['X-CNPJ'] ?? '';
    chamadas.push({ metodo: req.metodo, caminho: url.pathname, cnpj, corpo: req.corpo });
    if (!CHAVES[cnpj] || req.cabecalhos?.['X-Api-Key'] !== CHAVES[cnpj]) throw new CredencialInvalida();
    if (req.metodo === 'GET' && url.pathname === '/api/v1/products') {
      const todos = CATALOGOS[cnpj];
      return { status: 200, corpo: { pageIndex: 0, pageSize: 100, count: todos.length, data: todos } };
    }
    if (req.metodo === 'POST' && url.pathname === '/api/v1/orders') return { status: 201, corpo: { codigo: cnpj === CNPJ_BAIRRO ? 702 : 701, reenvio: false } };
    if (req.metodo === 'GET' && url.pathname === '/api/v1/orders/702') return { status: 200, corpo: { codigo: 702, status: 'EM_SEPARACAO' } };
    throw new NaoEncontrado();
  },
};

const comApiFalsa = (ctx: CtxConector): CtxConector => ({ ...ctx, http: apiFalsa });
const automatizaDeTeste: Conector = {
  ...conectorAutomatizaApi,
  testarConexao: (ctx) => conectorAutomatizaApi.testarConexao(comApiFalsa(ctx)),
  lerCatalogoCompleto: (ctx) => conectorAutomatizaApi.lerCatalogoCompleto!(comApiFalsa(ctx)),
  criarPedido: (ctx, pedido) => conectorAutomatizaApi.criarPedido!(comApiFalsa(ctx), pedido),
  situacaoPedido: (ctx, id) => conectorAutomatizaApi.situacaoPedido!(comApiFalsa(ctx), id),
};

const ENTREGA = { nome: 'Ana Souza', telefone: '(38) 98888-7777', cep: '39400000', estado: 'MG', cidade: 'Curvelo', bairro: 'Centro', rua: 'Rua A', numero: '10' };

describe('unidades (filiais) da loja: catálogo e pedido de cada filial, pelo atendente (ou fila) da Kentro', () => {
  let app: INestApplication;
  let loja: { lojaId: string; chaveAdmin: string; chaveAtendimento: string };

  const http = () => request(app.getHttpServer());
  const admin = (r: request.Test) => r.set('X-Loja-Chave', loja.chaveAdmin);
  const atendimento = (r: request.Test) => r.set('X-Loja-Chave', loja.chaveAtendimento);
  const salvarIntegracao = (url = 'https://erp.teste') =>
    admin(http().put('/v1/loja/integracao')).send({ plataforma: 'automatiza-api', credenciais: { url_api: url, condicao_pix: '245' } });
  const criarUnidade = (nome: string, cnpj: string, chave: string, filas: number[]) =>
    admin(http().post('/v1/loja/unidades')).send({ nome, filas, credenciais: { cnpj, api_key: chave } });

  beforeAll(async () => {
    app = await criarAppDeTeste({}, { conectores: [conectorFalso, automatizaDeTeste] });
  });
  beforeEach(async () => {
    await limparBanco(prisma);
    chamadas.length = 0;
    ipSeq += 1;
    loja = (await http().post('/v1/lojas/registrar').set('X-Forwarded-For', `10.12.0.${ipSeq}`).send({ nome: 'Rede de farmácias' })).body;
    expect((await salvarIntegracao()).status).toBe(200);
  });
  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('cadastra as filiais: a primeira é a padrão, a chave volta mascarada e cada fila é de uma filial só', async () => {
    const lista = (await atendimento(http().get('/v1/conectores'))).body as Conector[];
    expect(lista.find((c) => c.id === 'automatiza-api')!.camposDeUnidade!.map((c) => c.chave)).toContain('cnpj');

    const centro = await criarUnidade('Centro', CNPJ_CENTRO, CHAVE_CENTRO, [10]);
    expect(centro.status).toBe(201);
    expect(centro.body).toMatchObject({ nome: 'Centro', filas: [10], padrao: true, credenciais: { cnpj: CNPJ_CENTRO, api_key: '••••' } });
    expect((await criarUnidade('Bairro', CNPJ_BAIRRO, CHAVE_BAIRRO, [20])).body.padrao).toBe(false);

    const repetida = await criarUnidade('Outra', CNPJ_CENTRO, CHAVE_CENTRO, [20]);
    expect(repetida.status).toBe(400);
    expect(repetida.body.erro.mensagem).toMatch(/fila 20 já é da unidade Bairro/);
    expect((await criarUnidade('Errada', CNPJ_CENTRO, 'nao-e-guid', [])).body.erro.mensagem).toMatch(/formato/);

    // Editar sem redigitar a chave (mascarada) mantém a gravada; o teste da unidade usa o CNPJ e a chave dela.
    const editada = await admin(http().put(`/v1/loja/unidades/${centro.body.id}`)).send({ nome: 'Centro (matriz)', filas: [10, 11], credenciais: { cnpj: CNPJ_CENTRO, api_key: '••••' } });
    expect(editada.status).toBe(200);
    expect(editada.body.padrao).toBe(true);
    const teste = await admin(http().post(`/v1/loja/unidades/${centro.body.id}/testar`));
    expect(teste.body).toMatchObject({ ok: false, mensagem: expect.stringContaining('ainda não foram sincronizados') });
    expect(chamadas.at(-1)).toMatchObject({ cnpj: CNPJ_CENTRO });
  });

  it('cada filial tem a sua cópia; o painel e o link seguem a fila do atendimento', async () => {
    const centro = (await criarUnidade('Centro', CNPJ_CENTRO, CHAVE_CENTRO, [10])).body;
    const bairro = (await criarUnidade('Bairro', CNPJ_BAIRRO, CHAVE_BAIRRO, [20])).body;
    expect((await admin(http().post('/v1/loja/catalogo-sincronizado/sincronizar'))).status).toBe(200);
    expect(new Set(chamadas.filter((c) => c.caminho === '/api/v1/products').map((c) => c.cnpj))).toEqual(new Set([CNPJ_CENTRO, CNPJ_BAIRRO]));
    expect((await admin(http().get(`/v1/loja/catalogo-sincronizado?unidade=${bairro.id}`))).body.total).toBe(2);
    expect((await admin(http().get('/v1/loja/catalogo-sincronizado'))).body.total).toBe(1); // a padrão (Centro)

    const doPainel = async (fila?: number) =>
      (await atendimento(http().get(`/v1/loja/catalogo/produtos${fila ? `?fila=${fila}` : ''}`))).body.itens.map((p: { id: string; preco: number; estoque: number }) => [p.id, p.preco, p.estoque]);
    expect(await doPainel(20)).toEqual([['1', 12, 2], ['2', 20, 3]]);
    expect(await doPainel(10)).toEqual([['1', 10, 5]]);
    expect(await doPainel(99)).toEqual([['1', 10, 5]]); // fila sem filial: a padrão
    expect(await doPainel()).toEqual([['1', 10, 5]]);

    const link = await atendimento(http().post('/v1/sessoes')).send({ chatId: '500', fila: 20 });
    expect(link.status).toBe(201);
    expect(link.body.unidadeId).toBe(bairro.id);
    const token = String(link.body.url).split('/c/')[1];
    const publico = await http().get(`/v1/catalogo/${token}/produtos`).set('X-Forwarded-For', `10.13.0.${ipSeq}`);
    expect(publico.body.itens.map((p: { id: string }) => p.id)).toEqual(['1', '2']);
    expect(publico.body).not.toHaveProperty('unidadeId');

    // Fila de outra filial no mesmo chat: o link aberto continua na filial em que nasceu.
    expect((await atendimento(http().post('/v1/sessoes')).send({ chatId: '500', fila: 10 })).body.unidadeId).toBe(bairro.id);
    expect(centro.id).not.toBe(bairro.id);
  });

  it('o atendente escolhe a filial (vence a fila), e cada atendente é de uma filial só', async () => {
    const centro = (await admin(http().post('/v1/loja/unidades')).send({ nome: 'Centro', atendentes: [7], filas: [10], credenciais: { cnpj: CNPJ_CENTRO, api_key: CHAVE_CENTRO } })).body;
    const bairro = (await admin(http().post('/v1/loja/unidades')).send({ nome: 'Bairro', atendentes: [8, 9], filas: [20], credenciais: { cnpj: CNPJ_BAIRRO, api_key: CHAVE_BAIRRO } })).body;
    expect(bairro.atendentes).toEqual([8, 9]);
    const repetido = await admin(http().post('/v1/loja/unidades')).send({ nome: 'Outra', atendentes: [9], filas: [], credenciais: { cnpj: CNPJ_CENTRO, api_key: CHAVE_CENTRO } });
    expect(repetido.status).toBe(400);
    expect(repetido.body.erro.mensagem).toMatch(/atendente 9 já é da unidade Bairro/);
    await admin(http().post('/v1/loja/catalogo-sincronizado/sincronizar'));

    const doPainel = async (consulta: string) =>
      (await atendimento(http().get(`/v1/loja/catalogo/produtos?${consulta}`))).body.itens.map((p: { id: string }) => p.id);
    expect(await doPainel('atendente=8')).toEqual(['1', '2']);
    expect(await doPainel('atendente=8&fila=10')).toEqual(['1', '2']); // o atendente vence a fila
    expect(await doPainel('atendente=99&fila=20')).toEqual(['1', '2']); // atendente sem filial: vale a fila
    expect(await doPainel('atendente=99')).toEqual(['1']); // nenhum dos dois: a padrão

    expect((await atendimento(http().post('/v1/sessoes')).send({ chatId: '700', atendenteId: 9, fila: 10 })).body.unidadeId).toBe(bairro.id);
    expect((await atendimento(http().post('/v1/sessoes')).send({ chatId: '701', atendenteId: 7 })).body.unidadeId).toBe(centro.id);
    // URA sem atendente: a fila decide.
    const chaveAutomacao = (await admin(http().post('/v1/loja/chave-automacao/rotacionar'))).body.chave as string;
    const ura = await http().post('/v1/automacao/link').set('X-Loja-Chave', chaveAutomacao).send({ chatId: '702', fila: 20 });
    expect(ura.status).toBe(200);
    expect((await prisma.sessao.findUniqueOrThrow({ where: { id: ura.body.sessaoId } })).unidadeId).toBe(bairro.id);
  });

  it('o pedido vai para o CNPJ da filial do atendimento, e a situação é lida nela', async () => {
    await criarUnidade('Centro', CNPJ_CENTRO, CHAVE_CENTRO, [10]);
    const bairro = (await criarUnidade('Bairro', CNPJ_BAIRRO, CHAVE_BAIRRO, [20])).body;
    await admin(http().post('/v1/loja/catalogo-sincronizado/sincronizar'));
    await admin(http().patch('/v1/loja/configuracoes')).send({ modoPedido: 'criar_pedido', frete: { regra: 'fixo', valor: 5 } });

    const link = (await atendimento(http().post('/v1/sessoes')).send({ chatId: '600', fila: 20 })).body;
    const token = String(link.url).split('/c/')[1];
    const ip = `10.14.0.${ipSeq}`;
    expect((await http().put(`/v1/catalogo/${token}/carrinho`).set('X-Forwarded-For', ip).send({ itens: [{ produtoId: '2', quantidade: 1 }] })).status).toBe(200);
    const fim = await http().post(`/v1/catalogo/${token}/finalizar`).set('X-Forwarded-For', ip).send({ tipo: 'entrega', entrega: ENTREGA, pagamento: { forma: 'pix' } });
    expect(fim.status).toBe(200);
    expect(fim.body.pedido).toMatchObject({ idExterno: '702', numero: '702' });

    const envio = chamadas.find((c) => c.metodo === 'POST')!;
    expect(envio.cnpj).toBe(CNPJ_BAIRRO);
    expect(envio.corpo).toMatchObject({ itens: [{ codigoMercadoria: 2, valorUnitario: 20 }], pagamentos: [{ codigoCondicaoPagamento: '245', forma: 'PIX' }] });

    const sessao = await prisma.sessao.findFirstOrThrow({ where: { lojaId: loja.lojaId, chatId: '600' } });
    expect((sessao.pedido as { unidadeId?: string }).unidadeId).toBe(bairro.id);
    // A situação vai para a filial do pedido, mesmo que a padrão mude depois.
    await admin(http().put(`/v1/loja/unidades/${bairro.id}`)).send({ nome: 'Bairro', filas: [20], padrao: false, credenciais: { cnpj: CNPJ_BAIRRO, api_key: '••••' } });
    const situacao = await atendimento(http().post(`/v1/sessoes/${sessao.id}/pedido/atualizar`));
    expect(situacao.status).toBe(200);
    expect(situacao.body.pedido.descricao).toBe('Em separação');
    expect(chamadas.at(-1)).toMatchObject({ caminho: '/api/v1/orders/702', cnpj: CNPJ_BAIRRO });
  });

  it('trocar o endereço da API exige digitar de novo a chave de cada filial; remover a filial apaga a cópia dela', async () => {
    const centro = (await criarUnidade('Centro', CNPJ_CENTRO, CHAVE_CENTRO, [10])).body;
    const bairro = (await criarUnidade('Bairro', CNPJ_BAIRRO, CHAVE_BAIRRO, [20])).body;
    await admin(http().post('/v1/loja/catalogo-sincronizado/sincronizar'));

    expect((await salvarIntegracao('https://outro-erp.teste')).status).toBe(200);
    const teste = await admin(http().post(`/v1/loja/unidades/${centro.id}/testar`));
    expect(teste.body).toEqual({ ok: false, mensagem: expect.stringContaining('digite de novo') });
    const mascarada = await admin(http().put(`/v1/loja/unidades/${centro.id}`)).send({ nome: 'Centro', filas: [10], credenciais: { cnpj: CNPJ_CENTRO, api_key: '••••' } });
    expect(mascarada.status).toBe(400);

    expect((await admin(http().delete(`/v1/loja/unidades/${bairro.id}`))).status).toBe(204);
    expect(await prisma.produtoKentro.count({ where: { lojaId: loja.lojaId, unidade: bairro.id } })).toBe(0);
    expect(await prisma.produtoKentro.count({ where: { lojaId: loja.lojaId, unidade: centro.id } })).toBe(1);
  });
});
