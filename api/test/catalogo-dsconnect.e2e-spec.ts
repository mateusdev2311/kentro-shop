import { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { conectorDsConnect } from '../src/conectores/dsconnect/dsconnect.conector';
import { Conector, CtxConector, RequisicaoConector, RespostaConector } from '../src/conectores/nucleo/conector';
import { NaoEncontrado, PlataformaIndisponivel } from '../src/conectores/nucleo/erros';
import { SincronizacaoService } from '../src/integracoes/sincronizacao.service';
import { criarAppDeTeste } from './app';
import { conectorFalso } from './conectores/conector-falso';
import { limparBanco } from './limpar';

// DS Connect com a API falsa (respostas sintéticas): cópia completa, atualização parcial do estoque e rodada automática.

const prisma = new PrismaClient();
let ipSeq = 0;

const CREDENCIAIS = { url_api: 'https://dsconnect.teste', api_key: 'chave', loja: '7', fotos: 'nao', historico: 'sim' };

/** O que a API falsa responde agora (cada teste muda). */
let movimentados: Record<string, unknown>[] = [];
let falhar = false;
const chamadas: string[] = [];

const API: Record<string, () => unknown> = {
  '/api/v2/saldos': () => ({ dados: [{ loja: 7, produto: 1001, saldo: 3 }, { loja: 7, produto: 1003, saldo: 2 }, { loja: 7, produto: 2001, saldo: 1 }], totalPaginas: 1 }),
  '/api/v1/produtos/preco': () => ({ dados: [{ produto: 1001, precoVenda: 79.9 }, { produto: 1002, precoVenda: 79.9 }, { produto: 1003, precoVenda: 89.9 }, { produto: 2001, precoVenda: 250 }] }),
  '/api/v1/produtos': () => ({
    dados: [
      { codigo: 1001, referencia: 'CAM-01', descricao: 'CAMISETA BASICA', cor: 'PRETO', tamanho: 'P', classe: 'CAMISETAS' },
      { codigo: 1002, referencia: 'CAM-01', descricao: 'CAMISETA BASICA', cor: 'PRETO', tamanho: 'M', classe: 'CAMISETAS' },
      { codigo: 1003, referencia: 'CAM-01', descricao: 'CAMISETA BASICA', cor: 'BRANCO', tamanho: 'P', classe: 'CAMISETAS' },
      { codigo: 2001, referencia: 'BOL-9', descricao: 'BOLSA COURO', classe: 'ACESSORIOS' },
    ],
  }),
  '/api/v1/saldos/movimentados': () => ({ dados: movimentados }),
  '/api/v1/produtos/7/1002': () => ({ codigo: 1002, referencia: 'CAM-01', descricao: 'CAMISETA BASICA', cor: 'PRETO', tamanho: 'M', classe: 'CAMISETAS' }),
  '/api/v1/lojas': () => [{ codigo: 7, nomeFantasia: 'LOJA CENTRO' }],
};

const apiFalsa: CtxConector['http'] = {
  async requisitar(req: RequisicaoConector): Promise<RespostaConector> {
    const caminho = new URL(req.url).pathname;
    chamadas.push(caminho);
    if (falhar) throw new PlataformaIndisponivel();
    const rota = API[caminho];
    if (!rota) throw new NaoEncontrado();
    return { status: 200, corpo: rota() };
  },
};

/** O conector de verdade, com a API falsa no lugar do HTTP. */
const comApiFalsa = (ctx: CtxConector): CtxConector => ({ ...ctx, http: apiFalsa });
const dsConnectDeTeste: Conector = {
  ...conectorDsConnect,
  testarConexao: (ctx) => conectorDsConnect.testarConexao(comApiFalsa(ctx)),
  lerCatalogoCompleto: (ctx) => conectorDsConnect.lerCatalogoCompleto!(comApiFalsa(ctx)),
  lerAlteracoes: (ctx, desde) => conectorDsConnect.lerAlteracoes!(comApiFalsa(ctx), desde),
};

describe('catálogo do DS Connect (ERP Data System) sincronizado pela API', () => {
  let app: INestApplication;
  let loja: { lojaId: string; chaveAdmin: string; chaveAtendimento: string };

  const http = () => request(app.getHttpServer());
  const salvar = () => http().put('/v1/loja/integracao').set('X-Loja-Chave', loja.chaveAdmin).send({ plataforma: 'dsconnect', credenciais: CREDENCIAIS });
  const sincronizar = () => http().post('/v1/loja/catalogo-sincronizado/sincronizar').set('X-Loja-Chave', loja.chaveAdmin);
  const produto = (id: string) => http().get(`/v1/loja/catalogo/produtos/${id}`).set('X-Loja-Chave', loja.chaveAtendimento);
  const buscar = (termo: string) => http().get(`/v1/loja/catalogo/produtos?busca=${termo}`).set('X-Loja-Chave', loja.chaveAtendimento);

  beforeAll(async () => {
    app = await criarAppDeTeste({}, { conectores: [conectorFalso, dsConnectDeTeste] });
  });
  beforeEach(async () => {
    await limparBanco(prisma);
    movimentados = [];
    falhar = false;
    chamadas.length = 0;
    ipSeq += 1;
    loja = (await http().post('/v1/lojas/registrar').set('X-Forwarded-For', `10.11.0.${ipSeq}`).send({ nome: 'Loja de roupas' })).body;
  });
  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('o conector aparece com a cópia diária, a atualização de estoque e os campos (chave mascarada)', async () => {
    const lista = (await http().get('/v1/conectores').set('X-Loja-Chave', loja.chaveAdmin)).body as Conector[];
    const ds = lista.find((c) => c.id === 'dsconnect')!;
    expect(ds.sincronizacao).toEqual({ minutos: 1440 });
    expect(ds.atualizacao).toEqual({ minutos: 15 });
    expect(ds.capacidades.criarPedido).toBe(false);
    expect((await salvar()).status).toBe(200);
    const lida = (await http().get('/v1/loja/integracao').set('X-Loja-Chave', loja.chaveAdmin)).body;
    expect(lida.credenciais.api_key).not.toBe('chave');
  });

  it('sincroniza, testa e serve o catálogo com as grades; a busca acha pelo código da grade', async () => {
    await salvar();
    const s = await sincronizar();
    expect(s.status).toBe(200);
    expect(s.body.total).toBe(2);
    expect((await http().post('/v1/loja/integracao/testar').set('X-Loja-Chave', loja.chaveAdmin)).body).toMatchObject({ ok: true });
    const camiseta = (await produto('ref-CAM-01')).body;
    expect(camiseta.variacoes.map((v: { sku: string }) => v.sku)).toEqual(['1003', '1001']);
    expect((await buscar('1003')).body.itens.map((p: { id: string }) => p.id)).toEqual(['ref-CAM-01']);
  });

  it('atualização parcial: troca o estoque, acrescenta a grade que voltou e não mexe no resto', async () => {
    await salvar();
    await sincronizar();
    movimentados = [
      { loja: 7, produto: 1001, saldo: 0 },
      { loja: 7, produto: 1002, saldo: 4 },
    ];
    chamadas.length = 0;
    expect(await app.get(SincronizacaoService).atualizar(loja.lojaId)).toEqual({ atualizados: 1 });
    expect(chamadas).toEqual(['/api/v1/saldos/movimentados', '/api/v1/produtos/7/1002', '/api/v1/produtos/preco']);
    const camiseta = (await produto('ref-CAM-01')).body;
    expect(camiseta.variacoes.map((v: { sku: string; estoque: number }) => [v.sku, v.estoque])).toEqual([
      ['1003', 2],
      ['1002', 4],
      ['1001', 0],
    ]);
    expect((await produto('ref-BOL-9')).body.estoque).toBe(1);
    const c = await prisma.catalogoKentro.findUnique({ where: { lojaId_unidade: { lojaId: loja.lojaId, unidade: '' } } });
    expect(c?.alteracoesEm).toBeInstanceOf(Date);
    expect(c?.total).toBe(2);
    expect(c?.loteAtual).toBeNull();
  });

  it('rodada automática: estoque a cada 15 min, cópia completa só depois de um dia; falha espera o intervalo', async () => {
    await salvar();
    await sincronizar();
    const sinc = app.get(SincronizacaoService);
    const agora = Date.now();
    chamadas.length = 0;

    await sinc.rodada(agora + 5 * 60_000); // nada vencido
    expect(chamadas).toEqual([]);

    await sinc.rodada(agora + 16 * 60_000); // estoque vencido: só os movimentados
    expect(chamadas).toEqual(['/api/v1/saldos/movimentados']);

    chamadas.length = 0;
    falhar = true;
    await sinc.rodada(Date.now() + 16 * 60_000); // falha não derruba a rodada nem apaga a cópia
    expect(chamadas.length).toBeGreaterThan(0);
    const c = await prisma.catalogoKentro.findUnique({ where: { lojaId_unidade: { lojaId: loja.lojaId, unidade: '' } } });
    expect(c?.alteracoesErroEm).toBeInstanceOf(Date);
    expect(c?.ultimoErro).toBeNull(); // a falha do estoque não aparece como falha da cópia
    expect(c?.loteAtual).toBeNull();

    chamadas.length = 0;
    await sinc.rodada(Date.now() + 5 * 60_000); // depois da falha, espera o intervalo
    expect(chamadas).toEqual([]);

    falhar = false;
    await sinc.rodada(Date.now() + 25 * 60 * 60_000); // um dia depois: cópia completa (não a parcial)
    expect(chamadas).toEqual(['/api/v2/saldos', '/api/v1/produtos/preco', '/api/v1/produtos']);
  });

  it('sem cópia completa, a atualização parcial não chama a API', async () => {
    await salvar();
    expect(await app.get(SincronizacaoService).atualizar(loja.lojaId)).toBeNull();
    expect(chamadas).toEqual([]);
  });
});
