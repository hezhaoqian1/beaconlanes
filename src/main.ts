import Phaser from 'phaser';
import { BattleScene } from './scenes/BattleScene.ts';
import { HeroSelectScene } from './scenes/HeroSelectScene.ts';

const config: Phaser.Types.Core.GameConfig = {
  type: Phaser.AUTO,
  parent: 'app',
  width: 1280,
  height: 720,
  backgroundColor: '#0b1024',
  scale: {
    mode: Phaser.Scale.FIT,
    autoCenter: Phaser.Scale.CENTER_BOTH,
  },
  scene: [HeroSelectScene, BattleScene],
};

new Phaser.Game(config);
