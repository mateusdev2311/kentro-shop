import { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { ConfigApp } from '../src/comum/config';
import { conectorDemonstracao } from '../src/conectores/demonstracao/demonstracao.conector';
import { TRADUCOES_ES } from '../src/conectores/demonstracao/espanhol';
import { nichoDe } from '../src/conectores/demonstracao/nichos';
import { CONFIG_APP, criarAppDeTeste } from './app';
import { conectorFalso } from './conectores/conector-falso';
import { limparBanco } from './limpar';

// Links públicos de demonstração (botão dos cartões de uma campanha): /demo/<ramo> e /demo/es/<ramo> abrem o
// catálogo da loja de demonstração, no ramo e no idioma do link, cada visitante com o seu carrinho.

const prisma = new PrismaClient();
let ipSeq = 0;

describe('links públicos de demonstração', () => {
  let app: INestApplication;
  let config: ConfigApp;
  const http = () => request(app.getHttpServer());
  const ip = () => `10.12.0.${++ipSeq}`;
  const abrirLink = (caminho: string, cookie?: string) => {
    const r = http().get(caminho).set('X-Forwarded-For', ip());
    return cookie ? r.set('Cookie', cookie) : r;
  };
  const tokenDe = (r: request.Response) => String(r.headers.location).replace(/^\/c\//, '');
  /** O SVG como texto (o supertest não lê image/svg+xml sozinho). */
  const svg = async (caminho: string) => {
    const r = await http()
      .get(caminho)
      .buffer(true)
      .parse((res, pronto) => {
        let texto = '';
        res.setEncoding('utf8');
        res.on('data', (parte: string) => (texto += parte));
        res.on('end', () => pronto(null, texto));
      });
    return { status: r.status, texto: r.body as string };
  };
  const catalogo = (token: string, rota: string) => http().get(`/v1/catalogo/${token}${rota}`).set('X-Forwarded-For', ip());

  async function lojaDemo(nicho = 'revestimentos'): Promise<string> {
    const loja = (await http().post('/v1/lojas/registrar').set('X-Forwarded-For', ip()).send({ nome: 'Kentro Demo' })).body;
    await http().put('/v1/loja/integracao').set('X-Loja-Chave', loja.chaveAdmin).send({ plataforma: 'demonstracao', credenciais: { codigo: 'demo', nicho } });
    config.demonstracao = { lojaId: loja.lojaId };
    return loja.lojaId;
  }

  beforeAll(async () => {
    app = await criarAppDeTeste({}, { conectores: [conectorDemonstracao, conectorFalso] });
    config = app.get(CONFIG_APP);
  });
  beforeEach(async () => {
    await limparBanco(prisma);
    config.demonstracao = null;
  });
  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('sem a loja de demonstração configurada, avisa nos dois idiomas', async () => {
    const r = await abrirLink('/demo/es/farmacia');
    expect(r.status).toBe(503);
    expect(r.text).toContain('não está disponível');
    expect(r.text).toContain('no está disponible');
  });

  it('/demo/es/<ramo>: catálogo do ramo em espanhol (aparência, categorias, produtos, busca, imagens e carrinho)', async () => {
    const lojaId = await lojaDemo();
    const es = TRADUCOES_ES.petshop;
    const r = await abrirLink('/demo/es/petshop');
    expect(r.status).toBe(302);
    expect(r.headers.location).toMatch(/^\/c\/[A-Za-z0-9_-]{20,}$/);
    expect(String(r.headers['set-cookie'])).toContain('kshop_demo_petshop_es=');
    const token = tokenDe(r);

    const sessao = await prisma.sessao.findUniqueOrThrow({ where: { token } });
    expect(sessao).toMatchObject({ lojaId, nicho: 'petshop', idioma: 'es' });
    expect(sessao.chatId).toMatch(/^demo:/);

    const abertura = (await catalogo(token, '/abrir')).body;
    expect(abertura.idioma).toBe('es');
    expect(abertura.tema.nome).toBe(es.loja.nome);
    expect(abertura.tema.boasVindas).toBe(es.loja.boasVindas);
    expect(abertura.tema.banners[0].url).toBe('/demo/banners/es/petshop-1.svg');

    const categorias = (await catalogo(token, '/categorias')).body as { id: string; nome: string }[];
    expect(categorias.map((c) => c.nome)).toEqual(nichoDe('petshop').categorias.map((c) => es.categorias[c.id]));

    const racao = (await catalogo(token, '/produtos/PET-RAC-CAD')).body;
    const t = es.produtos['PET-RAC-CAD'];
    expect(racao.nome).toBe(t.nome);
    expect(racao.descricao).toBe(t.descricao);
    expect(racao.imagens[0]).toBe('https://shop.teste/demo/imagens/es/PET-RAC-CAD.svg');
    expect(racao.atributosVariacao).toEqual([t.atributo]);
    expect(racao.preco).toBe(59.9);

    // A busca acha pelo nome em espanhol.
    const palavra = t.nome.split(' ')[0];
    const busca = (await catalogo(token, `/produtos?busca=${encodeURIComponent(palavra)}`)).body;
    expect(busca.itens.map((p: { id: string }) => p.id)).toContain('PET-RAC-CAD');

    // A imagem desenhada sai com o rótulo em espanhol.
    const imagem = await svg('/demo/imagens/es/PET-RAC-CAD.svg');
    expect(imagem.status).toBe(200);
    expect(imagem.texto).toContain(t.rotulo);

    // O item do carrinho volta com o nome em espanhol (o banco guarda o de português).
    const carrinho = await http()
      .put(`/v1/catalogo/${token}/carrinho`)
      .set('X-Forwarded-For', ip())
      .send({ itens: [{ produtoId: 'PET-RAC-FIL', quantidade: 1 }] });
    expect(carrinho.status).toBe(200);
    expect(carrinho.body.sessao.itens[0].nome).toBe(es.produtos['PET-RAC-FIL'].nome);
  });

  it('/demo/<ramo>: o mesmo ramo em português', async () => {
    await lojaDemo();
    const token = tokenDe(await abrirLink('/demo/petshop'));
    expect((await prisma.sessao.findUniqueOrThrow({ where: { token } })).idioma).toBeNull();
    const abertura = (await catalogo(token, '/abrir')).body;
    expect(abertura.idioma).toBe('pt');
    expect(abertura.tema.nome).toBe('Pet Modelo');
    expect(abertura.tema.banners[0].url).toBe('/demo/banners/petshop-1.svg');
    expect((await catalogo(token, '/produtos/PET-RAC-CAD')).body.nome).toBe('Ração Cães Adultos Frango e Arroz');
  });

  it('quem toca de novo volta ao mesmo carrinho; outra pessoa ganha um carrinho novo', async () => {
    await lojaDemo();
    const primeiro = await abrirLink('/demo/es/farmacia');
    const cookie = String(primeiro.headers['set-cookie']).split(';')[0];
    expect(tokenDe(await abrirLink('/demo/es/farmacia', cookie))).toBe(tokenDe(primeiro));
    expect(tokenDe(await abrirLink('/demo/es/farmacia'))).not.toBe(tokenDe(primeiro));
    // O cookie de um ramo não serve para outro.
    expect(tokenDe(await abrirLink('/demo/es/mercado', cookie.replace('farmacia', 'mercado')))).not.toBe(tokenDe(primeiro));
  });

  it('sem ramo ou com ramo desconhecido, abre o ramo padrão da loja de demonstração', async () => {
    await lojaDemo('mercado');
    for (const caminho of ['/demo', '/demo/es', '/demo/qualquer', '/demo/es/qualquer']) {
      const token = tokenDe(await abrirLink(caminho));
      expect((await prisma.sessao.findUniqueOrThrow({ where: { token } })).nicho).toBe('mercado');
    }
  });

  it('as imagens da demonstração continuam nos endereços de sempre', async () => {
    expect((await http().get('/demo/imagens/PET-RAC-CAD.svg')).status).toBe(200);
    expect((await http().get('/demo/banners/petshop-1.svg')).status).toBe(200);
    const banner = await svg('/demo/banners/es/petshop-1.svg');
    expect(banner.status).toBe(200);
    expect(banner.texto).toContain(TRADUCOES_ES.petshop.banners[0].titulo.split(' ')[0]);
    expect((await svg('/demo/banners/petshop-1.svg')).texto).not.toContain(TRADUCOES_ES.petshop.banners[0].titulo);
  });
});
