import Phaser from 'phaser';

class BootScene extends Phaser.Scene {
  constructor() {
    super('BootScene');
  }

  create(): void {
    const { width, height } = this.scale;
    const g = this.add.graphics();
    g.fillStyle(0x0b1024, 1);
    g.fillRect(0, 0, width, height);

    this.add
      .text(width / 2, height / 2, '烽垣三路 · Beacon Lanes', {
        fontSize: '32px',
        color: '#f2b84b',
      })
      .setOrigin(0.5);
  }
}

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
  scene: [BootScene],
};

new Phaser.Game(config);
