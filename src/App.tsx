import { HashRouter, Link, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth/AuthProvider';
import RequireHousehold from './auth/RequireHousehold';
import BottomNav from './components/BottomNav';
import UpdateBanner from './components/UpdateBanner';
import OfflineBanner from './components/OfflineBanner';
import CookMode from './screens/recipes/CookMode';
import WeekView from './screens/week/WeekView';
import AdhocPlan from './screens/adhoc/AdhocPlan';
import PlanMode from './screens/settings/PlanMode';
import { useAdhoc } from './lib/adhoc';
import ShopList from './screens/shop/ShopList';
import RecipeEditor from './screens/recipes/RecipeEditor';
import Pantry from './screens/pantry/Pantry';
import OtherShops from './screens/settings/OtherShops';
import TodayHourSettings from './screens/settings/TodayHourSettings';
import TodayHour from './screens/today/TodayHour';
import PlanningRules from './screens/settings/PlanningRules';
import RoastCook from './screens/recipes/RoastCook';
import RoastBuilder from './screens/recipes/RoastBuilder';
import StartFresh from './screens/settings/StartFresh';
import RecipeCard from './screens/recipes/RecipeCard';
import RecipeLibrary from './screens/recipes/RecipeLibrary';
import Household from './screens/settings/Household';
import Basics from './screens/settings/Basics';
import HouseRules from './screens/settings/HouseRules';
import Kitchen from './screens/settings/Kitchen';
import SettingsHome from './screens/settings/SettingsHome';
import Shopping from './screens/settings/Shopping';
import Staples from './screens/settings/Staples';
import UsualWeek from './screens/settings/UsualWeek';
import PlanChoicesScreen from './screens/week/PlanChoices';
import { isTablet, useWakeLock } from './lib/wakeLock';
import { askToKeepStorage, keepPhotos } from './lib/photoCache';
import { PHOTO_LARGE } from './lib/photoSizes';
import { repo } from './lib/repo';
import { useEffect } from 'react';

// On the iPad (it stands in the kitchen) the screen stays on while the app is open; phones lock as usual.
const TABLET = isTablet();

function Shell({ children }: { children: React.ReactNode }) {
  useWakeLock(TABLET);
  // A few seconds after opening, every photo not yet on the device downloads quietly, so pages show them at once.
  const { householdId } = useAuth();
  useEffect(() => {
    if (!householdId) return;
    const t = setTimeout(() => {
      void (async () => {
        try {
          await askToKeepStorage();
          await keepPhotos((await repo.photoPaths(householdId)).map((p) => repo.heroUrl(p, PHOTO_LARGE)));
        } catch { /* offline: photos still load as they're shown */ }
      })();
    }, 4000);
    return () => clearTimeout(t);
  }, [householdId]);
  return (
    <div className="mx-auto max-w-5xl pb-28">
      <header
        className="sticky z-10 flex items-center justify-between bg-bg py-3 print:hidden"
        style={{ top: 'env(safe-area-inset-top, 0px)' }}
      >
        <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">Family Food Planner</span>
        <Link to="/settings" className="rounded-lg border border-line bg-surface px-3 py-1.5 text-sm font-semibold no-underline">
          Settings
        </Link>
      </header>
      <OfflineBanner />
      <main>{children}</main>
      <BottomNav />
      <UpdateBanner />
    </div>
  );
}

/** The Week tab, or the ad-hoc plan when this phone is in ad-hoc (and the other way round). */
function WeekOr({ adhoc }: { adhoc: boolean }) {
  const on = useAdhoc();
  if (on !== adhoc) return <Navigate to={on ? '/adhoc' : '/week'} replace />;
  return adhoc ? <AdhocPlan /> : <WeekView />;
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<Navigate to="/week" replace />} />
      <Route path="/week" element={<WeekOr adhoc={false} />} />
      <Route path="/adhoc" element={<WeekOr adhoc />} />
      <Route path="/plan" element={<PlanChoicesScreen />} />
      <Route path="/today" element={<TodayHour />} />
      <Route path="/recipes" element={<RecipeLibrary />} />
      <Route path="/recipes/roast" element={<RoastBuilder />} />
      <Route path="/recipes/roast/cook" element={<RoastCook />} />
      <Route path="/recipes/:id" element={<RecipeCard />} />
      <Route path="/recipes/:id/cook" element={<CookMode />} />
      <Route path="/recipes/:id/edit" element={<RecipeEditor />} />
      <Route path="/pantry" element={<Pantry />} />
      <Route path="/shop" element={<ShopList />} />
      <Route path="/settings">
        <Route index element={<SettingsHome />} />
        <Route path="household" element={<Household />} />
        <Route path="week" element={<UsualWeek />} />
        <Route path="kitchen" element={<Kitchen />} />
        <Route path="rules" element={<HouseRules />} />
        <Route path="planning" element={<PlanningRules />} />
        <Route path="shops" element={<OtherShops />} />
        <Route path="hour" element={<TodayHourSettings />} />
        <Route path="fresh" element={<StartFresh />} />
        <Route path="shopping" element={<Shopping />} />
        <Route path="staples" element={<Staples />} />
        <Route path="basics" element={<Basics />} />
        <Route path="mode" element={<PlanMode />} />
      </Route>
      <Route path="*" element={<Navigate to="/week" replace />} />
    </Routes>
  );
}

export default function App() {
  return (
    <HashRouter>
      <AuthProvider>
        <div className="gutter">
          <RequireHousehold>
            <Shell>
              <AppRoutes />
            </Shell>
          </RequireHousehold>
        </div>
      </AuthProvider>
    </HashRouter>
  );
}
