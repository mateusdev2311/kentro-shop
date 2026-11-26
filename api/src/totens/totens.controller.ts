import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req, UseFilters, UseGuards } from '@nestjs/common';
import { SkipThrottle, Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { FiltroErrosConector } from '../conectores/nucleo/filtro';
import { ChaveLojaGuard, Papel, RequisicaoDaLoja } from '../lojas/chave-loja.guard';
import { AtualizarTotemDto, CriarTotemDto } from './dto';
import { TotensService } from './totens.service';

/** Aba Totens (extensão Admin): cadastro dos aparelhos de autoatendimento da loja. */
@Controller('v1/loja/totens')
@UseGuards(ChaveLojaGuard)
@Papel('admin')
export class TotensAdminController {
  constructor(private readonly totens: TotensService) {}

  @Get()
  listar(@Req() req: RequisicaoDaLoja) {
    return this.totens.listar(req.loja.id);
  }

  @Post()
  criar(@Req() req: RequisicaoDaLoja, @Body() dto: CriarTotemDto) {
    return this.totens.criar(req.loja.id, dto);
  }

  @Patch(':id')
  atualizar(@Req() req: RequisicaoDaLoja, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: AtualizarTotemDto) {
    return this.totens.atualizar(req.loja.id, id, dto);
  }

  @Post(':id/novo-codigo')
  @HttpCode(200)
  novoCodigo(@Req() req: RequisicaoDaLoja, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.totens.gerarNovoCodigo(req.loja.id, id);
  }

  @Delete(':id')
  async remover(@Req() req: RequisicaoDaLoja, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.totens.remover(req.loja.id, id);
    return { ok: true };
  }
}

/**
 * Rotas públicas do totem: o código do link identifica o aparelho. Depois de "começar", a compra usa as rotas do
 * catálogo do cliente com o token da sessão, como qualquer link.
 */
@Controller('v1/totem/:codigo')
@UseGuards(ThrottlerGuard)
@Throttle({ publico: { limit: 120, ttl: 60_000 } })
@SkipThrottle({ registro: true })
@UseFilters(FiltroErrosConector)
export class TotemPublicoController {
  constructor(private readonly totens: TotensService) {}

  @Get()
  ler(@Param('codigo') codigo: string) {
    return this.totens.publico(codigo);
  }

  /** Um aparelho começa no máximo umas poucas compras por minuto; o limite menor segura quem abusa do link público. */
  @Post('sessao')
  @Throttle({ publico: { limit: 30, ttl: 60_000 } })
  @HttpCode(201)
  iniciar(@Param('codigo') codigo: string) {
    return this.totens.iniciarCompra(codigo);
  }
}
