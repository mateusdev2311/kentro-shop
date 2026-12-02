import { Controller, Get, Param, Req, Res, UseGuards } from '@nestjs/common';
import { SkipThrottle, Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { Request, Response } from 'express';
import { Idioma } from '../conectores/demonstracao/espanhol/aplicar';
import { DemonstracaoPublicaService } from './demonstracao-publica.service';

const COOKIE_DIAS = 7;

const INDISPONIVEL = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Kentro Shop</title></head>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 16px;text-align:center;color:#333">
<p>A demonstração não está disponível agora. Fale com a Kentro.</p>
<p lang="es">La demostración no está disponible en este momento. Habla con Kentro.</p></body></html>`;

const nomeDoCookie = (nicho: string, idioma: Idioma) => `kshop_demo_${nicho}_${idioma}`;

function lerCookie(req: Request, nome: string): string | undefined {
  for (const parte of (req.headers.cookie ?? '').split(';')) {
    const [chave, ...valor] = parte.trim().split('=');
    if (chave === nome) return decodeURIComponent(valor.join('='));
  }
  return undefined;
}

/**
 * Links públicos de demonstração para o botão dos cartões de uma campanha: /demo, /demo/<ramo>, /demo/es e
 * /demo/es/<ramo>. Abrem o catálogo da loja de demonstração (redirecionam para /c/<token>). Sem chave: cada IP
 * abre no máximo 30 carrinhos por minuto.
 */
@Controller('demo')
@UseGuards(ThrottlerGuard)
@Throttle({ publico: { limit: 30, ttl: 60_000 } })
@SkipThrottle({ registro: true })
export class DemonstracaoPublicaController {
  constructor(private readonly demonstracao: DemonstracaoPublicaService) {}

  // O "es" vem antes de ":ramo": /demo/es é o espanhol no ramo padrão, não um ramo chamado "es".
  @Get()
  portugues(@Req() req: Request, @Res() res: Response) {
    return this.abrir(undefined, 'pt', req, res);
  }

  @Get('es')
  espanhol(@Req() req: Request, @Res() res: Response) {
    return this.abrir(undefined, 'es', req, res);
  }

  @Get('es/:ramo')
  ramoEmEspanhol(@Param('ramo') ramo: string, @Req() req: Request, @Res() res: Response) {
    return this.abrir(ramo, 'es', req, res);
  }

  @Get(':ramo')
  ramoEmPortugues(@Param('ramo') ramo: string, @Req() req: Request, @Res() res: Response) {
    return this.abrir(ramo, 'pt', req, res);
  }

  private async abrir(pedido: string | undefined, idioma: Idioma, req: Request, res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    const nicho = await this.demonstracao.ramo(pedido?.trim().toLowerCase());
    if (!nicho) {
      res.status(503).type('html').send(INDISPONIVEL);
      return;
    }
    const cookie = nomeDoCookie(nicho, idioma);
    const token = await this.demonstracao.token(nicho, idioma, lerCookie(req, cookie));
    res.cookie(cookie, token, { maxAge: COOKIE_DIAS * 86_400_000, httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/demo' });
    res.redirect(302, `/c/${token}`);
  }
}
