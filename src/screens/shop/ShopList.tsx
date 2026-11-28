import { useAdhoc } from '../../lib/adhoc';
import AdhocShop from '../adhoc/AdhocShop';
import Shopping from './Shopping';
import SparList from './SparList';

/** The Shop tab: the approved week's shopping as tiles (Sainsbury's, the top-up list, other shops, the cupboard
 *  check), or, on a phone in ad-hoc, the ad-hoc shop and the quick list. */
export default function ShopList() {
  const adhoc = useAdhoc();
  return (
    <section className="grid gap-4 py-4">
      <h1 className="text-3xl font-bold">{adhoc ? 'Ad-hoc shopping' : 'Shop'}</h1>
      {adhoc ? <><SparList /><AdhocShop /></> : <Shopping />}
    </section>
  );
}
