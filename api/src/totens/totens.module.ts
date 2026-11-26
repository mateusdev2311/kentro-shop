import { Module } from '@nestjs/common';
import { IntegracoesModule } from '../integracoes/integracoes.module';
import { LojasModule } from '../lojas/lojas.module';
import { SessoesModule } from '../sessoes/sessoes.module';
import { TotemPaginaController } from './totem-pagina.controller';
import { TotemPublicoController, TotensAdminController } from './totens.controller';
import { TotensService } from './totens.service';

@Module({
  imports: [LojasModule, IntegracoesModule, SessoesModule],
  controllers: [TotensAdminController, TotemPublicoController, TotemPaginaController],
  providers: [TotensService],
})
export class TotensModule {}
