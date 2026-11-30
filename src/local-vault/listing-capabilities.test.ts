import {describe,it,expect} from 'vitest';
import {listingCapabilities} from './listing-capabilities';
import type {VaultListing} from './bridge';
const base:VaultListing={root:'/local',items:[{path:'Notes/a.textpack',itemId:'a',canEditContent:true},{path:'Notes/b.textpack',itemId:'b',canEditContent:false}],fullAccess:false,canCreateContent:false,writableFolders:['Notes']};
describe('shared listing capabilities',()=>{
 it('allows folder editor creation only within granted folder, not move/delete',()=>{const c=listingCapabilities(base,null,true);expect(c.create('Notes')).toBe(true);expect(c.create('Notes/Child')).toBe(true);expect(c.create('NotesOther')).toBe(false);expect(c.create('')).toBe(false);expect(c.manageFiles).toBe(false);expect(c.edit('Notes/a.textpack')).toBe(true);expect(c.edit('Notes/b.textpack')).toBe(false);expect(c.edit('retained-copy.textpack')).toBe(false);});
 it('denies missing scoped permissions and honors explicit view-only on native',()=>{const c=listingCapabilities({...base,writableFolders:undefined,items:[{path:'Notes/a.textpack'}]},null,true);expect(c.create('Notes')).toBe(false);expect(c.edit('Notes/a.textpack')).toBe(false);});
 it('requires both full access and write capability for move/delete',()=>{expect(listingCapabilities({...base,fullAccess:true},null,true).manageFiles).toBe(false);expect(listingCapabilities({...base,fullAccess:true,canCreateContent:true},null,true).manageFiles).toBe(true);});
 it('retains legacy local-only adapter behavior without granting web defaults',()=>{const legacy={root:'/local',items:[{path:'a'}]};expect(listingCapabilities(legacy,null,true).edit('a')).toBe(true);expect(listingCapabilities(legacy,null,false).edit('a')).toBe(false);});
 it('does not treat a known bound native root as local while permissions are loading', () => {
  const capabilities = listingCapabilities({ root: '/mirror', localOnly: false, items: [{ path: 'note.textpack' }] }, null, true);
  expect(capabilities.manageFiles).toBe(false);
  expect(capabilities.create('')).toBe(false);
  expect(capabilities.edit('note.textpack')).toBe(false);
 });
});
describe('edit permission by item identity',()=>{
 const listing:VaultListing={root:'/shared',items:[{path:'Notes/Renamed.textpack',itemId:'a',canEditContent:true},{path:'Notes/b.textpack',itemId:'b',canEditContent:false}],fullAccess:false,canCreateContent:false,writableFolders:[]};
 it('answers from the identity row when the opened path left the listing',()=>{const c=listingCapabilities(listing,null,true);expect(c.editItem('a','Notes/Old.textpack')).toBe(true);expect(c.editItem('b','Notes/Old.textpack')).toBe(false);});
 it('never grants an unknown identity or a path row that explicitly denies',()=>{const c=listingCapabilities(listing,null,true);expect(c.editItem('missing','Notes/Old.textpack')).toBe(false);expect(c.editItem(null,'Notes/Old.textpack')).toBe(false);expect(c.editItem('a','Notes/b.textpack')).toBe(false);});
 it('refuses ambiguous identities',()=>{const c=listingCapabilities({...listing,items:[...listing.items,{path:'Notes/Copy.textpack',itemId:'a',canEditContent:true}]},null,true);expect(c.editItem('a','Notes/Old.textpack')).toBe(false);});
});
describe('a just-created item before the listing shows it',()=>{
 const owner:VaultListing={root:'/owned',items:[{path:'Notes/a.textpack',itemId:'a',canEditContent:true}],fullAccess:true,canCreateContent:true,writableFolders:[]};
 const created={root:'/owned',itemId:'new',path:'Notes/Untitled.textpack'};
 it('stays editable where its folder accepts new content',()=>{expect(listingCapabilities(owner,null,true).editItem('new',created.path)).toBe(false);expect(listingCapabilities(owner,null,true,created).editItem('new',created.path)).toBe(true);expect(listingCapabilities({...base,root:'/owned'},null,true,created).editItem('new',created.path)).toBe(true);});
 it('stays read-only for viewers, other roots, other identities and other paths',()=>{const viewer={...owner,fullAccess:false,canCreateContent:false,writableFolders:[]};expect(listingCapabilities(viewer,null,true,created).editItem('new',created.path)).toBe(false);expect(listingCapabilities({...owner,fullAccess:true,canCreateContent:false},null,true,created).editItem('new',created.path)).toBe(false);expect(listingCapabilities({...base,root:'/owned',writableFolders:['Blog']},null,true,created).editItem('new',created.path)).toBe(false);expect(listingCapabilities({...owner,root:'/other'},null,true,created).editItem('new',created.path)).toBe(false);expect(listingCapabilities(owner,null,true,created).editItem('other',created.path)).toBe(false);expect(listingCapabilities(owner,null,true,created).editItem('new','Notes/Elsewhere.textpack')).toBe(false);expect(listingCapabilities(owner,null,true,created).editItem(null,created.path)).toBe(false);});
 it('lets the listing answer once any row names its path or identity',()=>{const c=(items:VaultListing['items'])=>listingCapabilities({...owner,items},null,true,created);expect(c([{path:created.path,itemId:'new',canEditContent:false}]).editItem('new',created.path)).toBe(false);expect(c([{path:created.path,itemId:'x',canEditContent:false}]).editItem('new',created.path)).toBe(false);expect(c([{path:'Notes/Moved.textpack',itemId:'new',canEditContent:false}]).editItem('new',created.path)).toBe(false);expect(c([{path:'Notes/Moved.textpack',itemId:'new',canEditContent:true},{path:'Notes/Copy.textpack',itemId:'new',canEditContent:true}]).editItem('new',created.path)).toBe(false);});
});
