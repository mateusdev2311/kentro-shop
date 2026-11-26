import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import { Controller, Get, Inject, Param, Res, UseGuards } from '@nestjs/common';
import { SkipThrottle, Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { Response } from 'express';
import { ConfigApp, CONFIG_APP } from '../comum/config';
import { ErroApi } from '../comum/erros';
import { iconePng } from './icone-png';
import { SW_TOTEM } from './sw-totem';
import { TotensService } from './totens.service';

const TAMANHOS_ICONE = new Set([192, 512]);

const escapar = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Página do totem e o que o torna um app instalável (PWA): o manifest de cada totem, os ícones na cor da loja e o
 * service worker. A página é a mesma do catálogo; o código do link é lido por ela.
 */
@Controller('totem')
@UseGuards(ThrottlerGuard)
@Throttle({ publico: { limit: 120, ttl: 60_000 } })
@SkipThrottle({ registro: true })
export class TotemPaginaController {
  constructor(
    private readonly totens: TotensService,
    @Inject(CONFIG_APP) private readonly config: ConfigApp,
  ) {}

  // Antes de :codigo, senão "sw.js" seria lido como código de totem.
  @Get('sw.js')
  sw(@Res() res: Response): void {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Service-Worker-Allowed', '/totem/');
    res.send(SW_TOTEM);
  }

  @Get(':codigo')
  async pagina(@Param('codigo') codigo: string, @Res() res: Response): Promise<void> {
    let html = await readFile(path.join(this.config.dirPublic, 'index.html'), 'utf8');
    const app = await this.totens.dadosDoApp(codigo);
    // Código desconhecido: a página abre sem o manifest e mostra "totem não encontrado".
    if (app) {
      const base = `/totem/${codigo}`;
      const cabeca = [
        `<link rel="manifest" href="${base}/manifest.webmanifest">`,
        `<meta name="theme-color" content="${app.cor}">`,
        `<link rel="apple-touch-icon" href="${base}/icone-192.png">`,
        '<meta name="mobile-web-app-capable" content="yes">',
        '<meta name="apple-mobile-web-app-capable" content="yes">',
        `<meta name="apple-mobile-web-app-title" content="${escapar(app.loja)}">`,
      ].join('');
      html = html.includes('</head>') ? html.replace('</head>', `${cabeca}</head>`) : cabeca + html;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(html);
  }

  @Get(':codigo/manifest.webmanifest')
  async manifest(@Param('codigo') codigo: string, @Res() res: Response): Promise<void> {
    const app = await this.totens.dadosDoApp(codigo);
    if (!app) throw new ErroApi(404, 'TOTEM_NAO_ENCONTRADO', 'Totem não encontrado.');
    const base = `/totem/${codigo}`;
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(
      JSON.stringify({
        id: base,
        name: `${app.loja} · ${app.totem}`,
        short_name: app.loja.slice(0, 30),
        description: 'Autoatendimento: escolha os produtos, pague no caixa e retire.',
        lang: 'pt-BR',
        start_url: base,
        scope: base,
        display: 'fullscreen',
        display_override: ['fullscreen', 'standalone'],
        orientation: 'any',
        background_color: '#f5f2ec',
        theme_color: app.cor,
        icons: [
          { src: `${base}/icone-192.png`, sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: `${base}/icone-512.png`, sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: `${base}/icone-512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      }),
    );
  }

  @Get(':codigo/icone-:tamanho.png')
  async icone(@Param('codigo') codigo: string, @Param('tamanho') tamanho: string, @Res() res: Response): Promise<void> {
    const lado = Number(tamanho);
    const app = TAMANHOS_ICONE.has(lado) ? await this.totens.dadosDoApp(codigo) : null;
    if (!app) throw new ErroApi(404, 'NAO_ENCONTRADO', 'Ícone não encontrado.');
    res.setHeader('Content-Type', 'image/png');
    // A cor da loja pode mudar: um dia de cache basta.
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(iconePng(lado, app.cor));
  }
}
