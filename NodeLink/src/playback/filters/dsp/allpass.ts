export default class Allpass {
  public x1 = 0
  public y1 = 0
  private a = 0

  public setCoefficient(a: number): void {
    this.a = Math.max(-0.999, Math.min(0.999, a))
  }

  public process(sample: number): number {
    const output = this.a * sample + this.x1 - this.a * this.y1

    this.x1 = sample
    this.y1 = output

    return output
  }
}
