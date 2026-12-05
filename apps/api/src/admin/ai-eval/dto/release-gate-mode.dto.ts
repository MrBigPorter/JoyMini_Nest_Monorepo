import { IsIn } from 'class-validator';
import { RELEASE_GATE_MODES, type ReleaseGateMode } from '../release-gate-mode';

/** 发布门禁模式写入：只接受 advisory / enforce，非法值直接 400。 */
export class SetReleaseGateModeDto {
  @IsIn(RELEASE_GATE_MODES as unknown as string[])
  mode!: ReleaseGateMode;
}
