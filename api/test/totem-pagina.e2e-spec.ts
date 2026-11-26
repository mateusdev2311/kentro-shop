import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { inflateSync } from 'node:zlib';
import { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { criarAppDeTeste } from './app';
import { lojaIntegrada, LojaDeTeste } from './apoio-sessao';
import { limparBanco } from './limpar';

const prisma = new PrismaClient();

describe('página e app instalável (PWA) do totem', () => {
  let app: INestApplication;
  let loja: LojaDeTeste;
  let codigo: string;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    const dirPublic = mkdtempSync(path.join(tmpdir(), 'kentro-shop-public-'));
    writeFileSync(path.join(dirPublic, 'index.html'), '<!doctype html><html><head><title>Catálogo</title></head><body><div id="app"></div></body></html>');
    app = await criarAppDeTeste({ dirPublic });
  });
  beforeEach(async () => {
    await limparBanco(prisma);
    loja = await lojaIntegrada(app);
    await http()
      .patch('/v1/loja/configuracoes')
      .set('X-Loja-Chave', loja.chaveAdmin)
      .send({ tema: { nome: 'Farmácia Boa Saúde', corPrimaria: '#0f766e' }, lojasRetirada: [{ id: 'centro', nome: 'Centro', endereco: 'Rua A, 1' }] });
    const totem = (await http().post('/v1/loja/totens').set('X-Loja-Chave', loja.chaveAdmin).send({ nome: 'Entrada', lojaRetiradaId: 'centro' })).body;
    codigo = totem.url.split('/totem/')[1];
  });
  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('a página do totem é a do catálogo, com o manifest, a cor da loja e o ícone para instalar', async () => {
    const res = await http().get(`/totem/${codigo}`);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-cache');
    expect(res.text).toContain('id="app"');
    expect(res.text).toContain(`<link rel="manifest" href="/totem/${codigo}/manifest.webmanifest">`);
    expect(res.text).toContain('<meta name="theme-color" content="#0f766e">');
    expect(res.text).toContain(`<link rel="apple-touch-icon" href="/totem/${codigo}/icone-192.png">`);
    expect(res.text.indexOf('rel="manifest"')).toBeLessThan(res.text.indexOf('</head>'));
  });

  it('código desconhecido: a página abre sem o manifest (ela mesma avisa que o totem não existe)', async () => {
    const res = await http().get('/totem/codigo-que-nao-existe-1234');
    expect(res.status).toBe(200);
    expect(res.text).toContain('id="app"');
    expect(res.text).not.toContain('manifest');
    expect((await http().get('/totem/codigo-que-nao-existe-1234/manifest.webmanifest')).status).toBe(404);
  });

  it('manifest de cada totem: tela cheia, limitado ao link dele, com os ícones', async () => {
    const res = await http().get(`/totem/${codigo}/manifest.webmanifest`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/manifest+json');
    const base = `/totem/${codigo}`;
    expect(JSON.parse(res.text)).toMatchObject({
      id: base,
      name: 'Farmácia Boa Saúde · Entrada',
      short_name: 'Farmácia Boa Saúde',
      start_url: base,
      scope: base,
      display: 'fullscreen',
      theme_color: '#0f766e',
      icons: [
        { src: `${base}/icone-192.png`, sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: `${base}/icone-512.png`, sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: `${base}/icone-512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
    });
  });

  it('ícones em PNG no tamanho pedido, com o fundo na cor da loja; outros tamanhos não existem', async () => {
    for (const lado of [192, 512]) {
      const res = await http().get(`/totem/${codigo}/icone-${lado}.png`).buffer(true).parse((r, fim) => {
        const partes: Buffer[] = [];
        r.on('data', (p: Buffer) => partes.push(p));
        r.on('end', () => fim(null, Buffer.concat(partes)));
      });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('image/png');
      const png = res.body as Buffer;
      expect(png.subarray(1, 4).toString('ascii')).toBe('PNG');
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([lado, lado]);
      // Canto do ícone (fora da sacola): a cor da loja.
      const idat = png.indexOf('IDAT');
      const bruto = inflateSync(png.subarray(idat + 4, idat + 4 + png.readUInt32BE(idat - 4)));
      expect([...bruto.subarray(1, 4)]).toEqual([0x0f, 0x76, 0x6e]);
    }
    expect((await http().get(`/totem/${codigo}/icone-64.png`)).status).toBe(404);
  });

  it('service worker do totem: sem cache, escopo /totem/ e nunca guarda as rotas da API', async () => {
    const res = await http().get('/totem/sw.js');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/javascript');
    expect(res.headers['cache-control']).toBe('no-cache');
    expect(res.headers['service-worker-allowed']).toBe('/totem/');
    expect(res.text).toContain("url.pathname.indexOf('/v1/') === 0) return;");
    expect(() => new Function(res.text)).not.toThrow();
  });
});
