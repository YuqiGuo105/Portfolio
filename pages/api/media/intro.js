import { publicServerClient } from '../../../src/lib/publicContent.mjs';
import { loadIntroPresentation } from '../../../src/lib/media/publishedCatalog.mjs';
import { createIntroHandler } from '../../../src/lib/media/introHandler.mjs';

export default createIntroHandler(() => loadIntroPresentation(publicServerClient()));
