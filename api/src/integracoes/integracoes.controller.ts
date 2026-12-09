import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Req, UseFilters, UseGuards } from '@nestjs/common';
import { RegistroConectores } from '../conectores/nucleo/registro';
import { FiltroErrosConector } from '../conectores/nucleo/filtro';
import { ChaveLojaGuard, Papel, RequisicaoDaLoja } from '../lojas/chave-loja.guard';
import { SalvarIntegracaoDto, SalvarUnidadeDto } from './dto';
import { IntegracoesService } from './integracoes.service';

@Controller('v1')
@UseGuards(ChaveLojaGuard)
@UseFilters(FiltroErrosConector)
export class IntegracoesController {
  constructor(
    private readonly integracoes: IntegracoesService,
    private readonly registro: RegistroConectores,
  ) {}

  @Get('conectores')
  @Papel('atendimento')
  conectores() {
    return this.registro
      .listar()
      .map(({ id, nome, capacidades, camposDeCredencial, camposDeUnidade, sincronizacao, atualizacao, fotosFtp, pagamentoNaEntrega }) => ({
        id,
        nome,
        capacidades,
        camposDeCredencial,
        ...(camposDeUnidade ? { camposDeUnidade } : {}),
        ...(sincronizacao ? { sincronizacao } : {}),
        ...(atualizacao ? { atualizacao } : {}),
        ...(fotosFtp ? { fotosFtp } : {}),
        ...(pagamentoNaEntrega ? { pagamentoNaEntrega } : {}),
      }));
  }

  @Get('loja/integracao')
  @Papel('admin')
  ler(@Req() req: RequisicaoDaLoja) {
    return this.integracoes.ler(req.loja.id);
  }

  @Put('loja/integracao')
  @Papel('admin')
  async salvar(@Req() req: RequisicaoDaLoja, @Body() dto: SalvarIntegracaoDto) {
    await this.integracoes.salvar(req.loja.id, dto.plataforma, dto.credenciais);
    return this.integracoes.ler(req.loja.id);
  }

  @Post('loja/integracao/testar')
  @HttpCode(200)
  @Papel('admin')
  testar(@Req() req: RequisicaoDaLoja) {
    return this.integracoes.testar(req.loja.id);
  }

  /** Unidades (filiais) da loja, para conectores com camposDeUnidade (ex.: um CNPJ e uma chave por filial). */
  @Get('loja/unidades')
  @Papel('admin')
  unidades(@Req() req: RequisicaoDaLoja) {
    return this.integracoes.listarUnidades(req.loja.id);
  }

  @Post('loja/unidades')
  @Papel('admin')
  criarUnidade(@Req() req: RequisicaoDaLoja, @Body() dto: SalvarUnidadeDto) {
    return this.integracoes.salvarUnidade(req.loja.id, null, dto);
  }

  @Put('loja/unidades/:id')
  @Papel('admin')
  alterarUnidade(@Req() req: RequisicaoDaLoja, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SalvarUnidadeDto) {
    return this.integracoes.salvarUnidade(req.loja.id, id, dto);
  }

  @Delete('loja/unidades/:id')
  @HttpCode(204)
  @Papel('admin')
  async removerUnidade(@Req() req: RequisicaoDaLoja, @Param('id', ParseUUIDPipe) id: string) {
    await this.integracoes.removerUnidade(req.loja.id, id);
  }

  @Post('loja/unidades/:id/testar')
  @HttpCode(200)
  @Papel('admin')
  testarUnidade(@Req() req: RequisicaoDaLoja, @Param('id', ParseUUIDPipe) id: string) {
    return this.integracoes.testarUnidade(req.loja.id, id);
  }
}
