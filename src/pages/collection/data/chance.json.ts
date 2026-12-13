import { distinctObjects } from '../../../lib/related-records.mjs';
import { works } from '../../../lib/catalog';
import { withBase } from '../../../lib/urls';
import { v3WorkRoute } from '../../../lib/v3';

export function GET() {
  return Response.json(distinctObjects(works.filter(work => work.hasPreview)).map(work => withBase(v3WorkRoute(work))));
}
