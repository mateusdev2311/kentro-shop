import { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AvisoKentro } from '../src/sessoes/aviso-kentro';
import { criarAppDeTeste } from './app';
import { lojaIntegrada, LojaDeTeste } from './apoio-sessao';
import { reiniciarFalso } from './conectores/conector-falso';
import { limparBanco } from './limpar';

// Link de campanha: a loja escolhe produtos do próprio catálogo e manda o mesmo link no disparo para muita gente.
// Cada pessoa que toca ganha o próprio carrinho, aberto nesses produtos.

const prisma = new PrismaClient();
const CAPTURA = 'https://cliente.atenderbem.com/webhookcapture/capture/690315f0f22b49608e952ef07f86c540';
const ENTREGA = { nome: 'Ana Souza', telefone: '(38) 98888-7777', cep: '39400000', estado: 'MG', cidade: 'Montes Claros', bairro: 'Centro', rua: 'Rua A', numero: '10' };
let ipSeq = 0;

describe('links de campanha', () => {
  let app: INestApplication;
  let loja: LojaDeTeste;
  const avisos: AvisoKentro[] = [];
  const http = () => request(app.getHttpServer());
  const ip = () => `10.13.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;
  const admin = (metodo: 'get' | 'post' | 'patch' | 'delete', url: string, chave = loja.chaveAdmin) => http()[metodo](url).set('X-Loja-Chave', chave);
  const criar = (corpo: object) => admin('post', '/v1/loja/links-campanha').send({ nome: 'Black Friday', produtoIds: ['id-A1', 'id-B2'], ...corpo });
  const tocar = (url: string, cookie?: string) => {
    const r = http().get(new URL(url).pathname).set('X-Forwarded-For', ip());
    return cookie ? r.set('Cookie', cookie) : r;
  };
  const tokenDe = (r: request.Response) => String(r.headers.location).replace(/^\/c\//, '');
  const cookieDe = (r: request.Response) => String(r.headers['set-cookie']).split(';')[0];

  beforeAll(async () => {
    app = await criarAppDeTeste({}, { envioAviso: async (_url, aviso) => (avisos.push(aviso), 200) });
  });
  beforeEach(async () => {
    reiniciarFalso();
    await limparBanco(prisma);
    avisos.length = 0;
    loja = await lojaIntegrada(app);
  });
  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('só o admin cria; recusa produto que não está no catálogo, dizendo qual', async () => {
    expect((await admin('post', '/v1/loja/links-campanha', loja.chaveAtendimento).send({ nome: 'X', produtoIds: ['id-A1'] })).status).toBe(403);
    const ruim = await criar({ produtoIds: ['id-A1', 'nao-existe'] });
    expect(ruim.status).toBe(400);
    expect(ruim.body.erro.mensagem).toContain('nao-existe');
    expect((await criar({ produtoIds: [] })).status).toBe(400);

    const r = await criar({ idioma: 'es' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ nome: 'Black Friday', produtoIds: ['id-A1', 'id-B2'], idioma: 'es', ativo: true, visitas: 0, pedidos: 0 });
    expect(r.body.url).toMatch(/^https:\/\/shop\.teste\/l\/[A-Za-z0-9_-]{12}$/);
  });

  it('cada pessoa ganha um carrinho aberto nos produtos escolhidos; quem toca de novo volta ao mesmo', async () => {
    const link = (await criar({})).body;
    const primeira = await tocar(link.url);
    expect(primeira.status).toBe(302);
    const token = tokenDe(primeira);

    const sessao = await prisma.sessao.findUniqueOrThrow({ where: { token } });
    expect(sessao).toMatchObject({ lojaId: loja.lojaId, linkCampanhaId: link.id, origem: 'campanha', geradoPor: 'Black Friday', idioma: null });
    expect(sessao.filtro).toEqual({ produtoIds: ['id-A1', 'id-B2'] });

    const abertura = (await http().get(`/v1/catalogo/${token}/abrir`).set('X-Forwarded-For', ip())).body;
    expect(abertura.filtro).toEqual({ produtoIds: ['id-A1', 'id-B2'] });
    expect(abertura.idioma).toBe('pt');
    const selecao = (await http().get(`/v1/catalogo/${token}/produtos?selecao=1`).set('X-Forwarded-For', ip())).body;
    expect(selecao.itens.map((p: { id: string }) => p.id)).toEqual(['id-A1', 'id-B2']);

    expect(tokenDe(await tocar(link.url, cookieDe(primeira)))).toBe(token);
    expect(tokenDe(await tocar(link.url))).not.toBe(token);
    expect((await admin('get', '/v1/loja/links-campanha')).body.links[0]).toMatchObject({ visitas: 2, pedidos: 0 });
  });

  it('link em espanhol abre o catálogo com as telas em espanhol', async () => {
    const link = (await criar({ idioma: 'es' })).body;
    const token = tokenDe(await tocar(link.url));
    expect((await http().get(`/v1/catalogo/${token}/abrir`).set('X-Forwarded-For', ip())).body.idioma).toBe('es');
    // Loja real: só as telas mudam. As categorias de id "1" e "2" não viram as da demonstração ("Porcelanatos"...).
    const categorias = (await http().get(`/v1/catalogo/${token}/categorias`).set('X-Forwarded-For', ip())).body;
    expect(categorias.map((c: { nome: string }) => c.nome)).toEqual(['Pisos', 'Argamassas']);
  });

  it('pedido finalizado conta no link, sai nos relatórios como campanha e avisa a Kentro sem chatId', async () => {
    await admin('patch', '/v1/loja/configuracoes').send({ urlCapturaKentro: CAPTURA });
    const link = (await criar({})).body;
    const token = tokenDe(await tocar(link.url));
    const endereco = ip();
    await http().put(`/v1/catalogo/${token}/carrinho`).set('X-Forwarded-For', endereco).send({ itens: [{ produtoId: 'id-A1', quantidade: 1 }] });
    const fim = await http().post(`/v1/catalogo/${token}/finalizar`).set('X-Forwarded-For', endereco).send({ tipo: 'entrega', entrega: ENTREGA });
    expect(fim.status).toBe(200);

    expect((await admin('get', '/v1/loja/links-campanha')).body.links[0]).toMatchObject({ visitas: 1, pedidos: 1 });
    expect(avisos).toHaveLength(1);
    expect(avisos[0]).toMatchObject({ chatId: '', nome: 'Ana Souza' });
    expect(avisos[0].telefone).toContain('98888');

    const rel = (await admin('get', '/v1/loja/relatorios')).body;
    expect(rel.porOrigem).toContainEqual(expect.objectContaining({ origem: 'campanha', links: 1, pedidos: 1 }));
  });

  it('desligado ou removido, o link para de abrir; os carrinhos já abertos continuam', async () => {
    const link = (await criar({})).body;
    const token = tokenDe(await tocar(link.url));

    const desligado = await admin('patch', `/v1/loja/links-campanha/${link.id}`).send({ ativo: false });
    expect(desligado.body).toMatchObject({ ativo: false, visitas: 1 });
    const fechado = await tocar(link.url);
    expect(fechado.status).toBe(404);
    expect(fechado.text).toContain('não está mais disponível');

    await admin('patch', `/v1/loja/links-campanha/${link.id}`).send({ ativo: true, produtoIds: ['id-B2'], nome: 'Natal' });
    const nova = await prisma.sessao.findUniqueOrThrow({ where: { token: tokenDe(await tocar(link.url)) } });
    expect(nova.filtro).toEqual({ produtoIds: ['id-B2'] });
    expect(nova.geradoPor).toBe('Natal');

    expect((await admin('delete', `/v1/loja/links-campanha/${link.id}`)).status).toBe(200);
    expect((await tocar(link.url)).status).toBe(404);
    expect((await http().get(`/v1/catalogo/${token}/abrir`).set('X-Forwarded-For', ip())).status).toBe(200);
    expect((await admin('delete', `/v1/loja/links-campanha/${link.id}`)).status).toBe(404);
  });

  it('a loja só mexe nos próprios links', async () => {
    const link = (await criar({})).body;
    const outra = await lojaIntegrada(app);
    expect((await admin('patch', `/v1/loja/links-campanha/${link.id}`, outra.chaveAdmin).send({ ativo: false })).status).toBe(404);
    expect((await admin('get', '/v1/loja/links-campanha', outra.chaveAdmin)).body.links).toEqual([]);
  });

  it('código inexistente ou malformado: página de link indisponível', async () => {
    expect((await http().get('/l/AAAAAAAAAAAA')).status).toBe(404);
    expect((await http().get('/l/curto')).status).toBe(404);
  });
});
