/**
 * Joins the wrapped lines of a long text: an indented line goes on from the line above it.
 * Why: what a model is told are long paragraphs, and here they should still fit on a screen.
 */
export const unwrap = (text: string) => text.replace(/\n +/g, " ");
