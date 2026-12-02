import { Module } from '@nestjs/common';
import { IntegracoesModule } from '../integracoes/integracoes.module';
import { SessoesModule } from '../sessoes/sessoes.module';
import { DemonstracaoPublicaController } from './demonstracao-publica.controller';
import { DemonstracaoPublicaService } from './demonstracao-publica.service';

@Module({
  imports: [IntegracoesModule, SessoesModule],
  controllers: [DemonstracaoPublicaController],
  providers: [DemonstracaoPublicaService],
})
export class DemonstracaoPublicaModule {}
