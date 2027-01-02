// The English texts that the first page does without. Every other route imports this file, and so does whatever
// else loads by itself and shows a text of its own; the texts are there then before anything is drawn.
import REST from 'virtual:catalog/rest';
import { addTexts } from './index.svelte';

addTexts(REST);
