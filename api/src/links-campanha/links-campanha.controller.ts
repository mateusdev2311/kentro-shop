import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { SkipThrottle, Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { Request, Response } from 'express';
import { FiltroErrosConector } from '../conectores/nucleo/filtro';
import { ChaveLojaGuard, Papel, RequisicaoDaLoja } from '../lojas/chave-loja.guard';
import { AtualizarLinkCampanhaDto, CriarLinkCampanhaDto } from './dto';
import { LinksCampanhaService } from './links-campanha.service';

/** Aba Campanhas (extensão Admin): links com produtos escolhidos para disparos. */
@Controller('v1/loja/links-campanha')
@UseGuards(ChaveLojaGuard)
@UseFilters(FiltroErrosConector)
@Papel('admin')
export class LinksCampanhaAdminController {
  constructor(private readonly links: LinksCampanhaService) {}

  @Get()
  listar(@Req() req: RequisicaoDaLoja) {
    return this.links.listar(req.loja.id);
  }

  @Post()
  criar(@Req() req: RequisicaoDaLoja, @Body() dto: CriarLinkCampanhaDto) {
    return this.links.criar(req.loja.id, dto);
  }

  @Patch(':id')
  atualizar(@Req() req: RequisicaoDaLoja, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: AtualizarLinkCampanhaDto) {
    return this.links.atualizar(req.loja.id, id, dto);
  }

  @Delete(':id')
  async remover(@Req() req: RequisicaoDaLoja, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.links.remover(req.loja.id, id);
    return { ok: true };
  }
}

const COOKIE_DIAS = 7;

const INDISPONIVEL = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link indisponível</title></head>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 16px;text-align:center;color:#333">
<p>Este link não está mais disponível. Fale com a loja pelo WhatsApp.</p>
<p lang="es">Este enlace ya no está disponible. Habla con la tienda por WhatsApp.</p></body></html>`;

function lerCookie(req: Request, nome: string): string | undefined {
  for (const parte of (req.headers.cookie ?? '').split(';')) {
    const [chave, ...valor] = parte.trim().split('=');
    if (chave === nome) return decodeURIComponent(valor.join('='));
  }
  return undefined;
}

/** O link público: abre (ou reabre) o carrinho de quem tocou e leva ao catálogo. Cada IP abre até 30 por minuto. */
@Controller('l')
@UseGuards(ThrottlerGuard)
@Throttle({ publico: { limit: 30, ttl: 60_000 } })
@SkipThrottle({ registro: true })
export class LinkCampanhaPublicoController {
  constructor(private readonly links: LinksCampanhaService) {}

  @Get(':codigo')
  async abrir(@Param('codigo') codigo: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    const cookie = `kshop_l_${codigo.replace(/[^A-Za-z0-9_-]/g, '')}`;
    const aberto = await this.links.abrir(codigo, lerCookie(req, cookie));
    if (!aberto) {
      res.status(404).type('html').send(INDISPONIVEL);
      return;
    }
    res.cookie(cookie, aberto.token, { maxAge: COOKIE_DIAS * 86_400_000, httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/l' });
    res.redirect(302, `/c/${aberto.token}`);
  }
}
