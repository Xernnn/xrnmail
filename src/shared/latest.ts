/** Which answers to take when they can come back in any order. An answer is late if something else has
 *  been asked about since, or a newer answer about the same thing is in already. One that's only
 *  followed by another question about the same thing is taken: while mail pours in, the next question
 *  is always on its way. */
export class Latest {
  private asked = 0
  private taken = 0
  private about = ''

  /** Notes a question [about] something. Its answer is taken if what this gives back says so. */
  ask(about: string): () => boolean {
    const mine = ++this.asked
    this.about = about
    return () => {
      if (about !== this.about || mine < this.taken) return false
      this.taken = mine
      return true
    }
  }
}
