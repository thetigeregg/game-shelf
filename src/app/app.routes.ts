import { Routes } from '@angular/router';

export const routes: Routes = [
  {
    path: 'admin/discovery-matches',
    loadComponent: () =>
      import('./admin-discovery-match/admin-discovery-match.page').then(
        (m) => m.AdminDiscoveryMatchPage
      ),
  },
  {
    path: 'settings',
    loadComponent: () => import('./settings/settings.page').then((m) => m.SettingsPage),
  },
  {
    path: 'tags',
    loadComponent: () => import('./tags/tags.page').then((m) => m.TagsPage),
  },
  {
    path: 'views',
    loadComponent: () => import('./views/views.page').then((m) => m.ViewsPage),
  },
  {
    path: 'metadata-validator',
    loadComponent: () =>
      import('./metadata-validator/metadata-validator.page').then((m) => m.MetadataValidatorPage),
  },
  {
    path: 'settings/notifications',
    loadComponent: () =>
      import('./settings/notification-settings.page').then((m) => m.NotificationSettingsPage),
  },
  {
    path: 'settings/copies',
    loadComponent: () => import('./settings/copy-settings.page').then((m) => m.CopySettingsPage),
  },
  {
    path: 'settings/copies/launchbox',
    loadComponent: () =>
      import('./settings/launchbox-review.page').then((m) => m.LaunchboxReviewPage),
  },
  {
    path: 'settings/ignored-recommendations',
    loadComponent: () =>
      import('./settings/ignored-recommendations.page').then((m) => m.IgnoredRecommendationsPage),
  },
  {
    path: 'tabs',
    loadComponent: () => import('./tabs/tabs.page').then((m) => m.TabsPage),
    children: [
      {
        path: 'explore',
        loadComponent: () => import('./explore/explore.page').then((m) => m.ExplorePage),
      },
      {
        path: 'collection',
        loadComponent: () =>
          import('./list-page/list-page.component').then((m) => m.ListPageComponent),
        data: { listType: 'collection' },
      },
      {
        path: 'wishlist',
        loadComponent: () =>
          import('./list-page/list-page.component').then((m) => m.ListPageComponent),
        data: { listType: 'wishlist' },
      },
      {
        path: 'series',
        loadComponent: () => import('./series/series.page').then((m) => m.SeriesPage),
      },
      {
        path: 'series/:id',
        loadComponent: () => import('./series/series-detail.page').then((m) => m.SeriesDetailPage),
      },
      {
        path: '',
        redirectTo: '/tabs/collection',
        pathMatch: 'full',
      },
    ],
  },
  {
    path: '',
    redirectTo: '/tabs/collection',
    pathMatch: 'full',
  },
];
