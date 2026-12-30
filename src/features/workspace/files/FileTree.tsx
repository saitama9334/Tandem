import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, FileText, Folder, FolderOpen, FolderPlus, FilePlus2, MoreHorizontal, PencilLine, Trash2 } from 'lucide-react';
import { cn } from '@/lib/cn';
import type { TreeNode } from '@/lib/files';

export interface TreeTarget {
  kind: 'file' | 'folder';
  id: string;
  path: string;
}

interface FileTreeProps {
  tree: TreeNode[];
  activeFileId: string | null;
  canEdit: boolean;
  onOpen(fileId: string): void;
  onNewFile(folderPath: string): void;
  onNewFolder(folderPath: string): void;
  onRename(target: TreeTarget): void;
  onDelete(target: TreeTarget): void;
}

interface MenuState {
  path: string;
  kind: 'file' | 'folder';
  id: string;
}

export function FileTree({
  tree,
  activeFileId,
  canEdit,
  onOpen,
  onNewFile,
  onNewFolder,
  onRename,
  onDelete,
}: FileTreeProps) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [menu, setMenu] = useState<MenuState | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    function onPointerDown(event: PointerEvent) {
      if (menuRef.current && event.target instanceof Node && menuRef.current.contains(event.target)) return;
      setMenu(null);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setMenu(null);
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menu]);

  function toggle(path: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function openMenu(target: MenuState) {
    setMenu((prev) => (prev && prev.path === target.path && prev.id === target.id ? null : target));
  }

  function renderNodes(nodes: TreeNode[], depth: number) {
    return nodes.map((node) => {
      const indent = { paddingLeft: `${depth * 14 + 8}px` };
      if (node.kind === 'folder') {
        const isOpen = !collapsed.has(node.path);
        const canTarget = node.folder !== null;
        return (
          <li key={`d:${node.path}`} className="fx-tree__item">
            <div className="fx-tree__row" style={indent}>
              <button
                type="button"
                className="fx-tree__chevron"
                aria-label={isOpen ? `Collapse ${node.path}` : `Expand ${node.path}`}
                aria-expanded={isOpen}
                onClick={() => toggle(node.path)}
              >
                {isOpen ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
              </button>
              <button type="button" className="fx-tree__name fx-tree__name--folder" onClick={() => toggle(node.path)}>
                {isOpen ? <FolderOpen size={15} aria-hidden="true" /> : <Folder size={15} aria-hidden="true" />}
                <span className="ws__file-path">{node.name}</span>
              </button>
              {canEdit && canTarget && (
                <button
                  type="button"
                  className="fx-tree__more"
                  aria-label={`Actions for folder ${node.path}`}
                  aria-haspopup="menu"
                  aria-expanded={menu?.path === node.path ? true : undefined}
                  onClick={() => openMenu({ path: node.path, kind: 'folder', id: node.folder!.id })}
                >
                  <MoreHorizontal size={14} aria-hidden="true" />
                </button>
              )}
              {menu?.path === node.path && menu.kind === 'folder' && (
                <div className="fx-menu" role="menu" ref={menuRef}>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenu(null);
                      onNewFile(node.path);
                    }}
                  >
                    <FilePlus2 size={14} aria-hidden="true" /> New file here
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenu(null);
                      onNewFolder(node.path);
                    }}
                  >
                    <FolderPlus size={14} aria-hidden="true" /> New folder here
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenu(null);
                      onRename({ kind: 'folder', id: node.folder!.id, path: node.path });
                    }}
                  >
                    <PencilLine size={14} aria-hidden="true" /> Rename
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="fx-menu__danger"
                    onClick={() => {
                      setMenu(null);
                      onDelete({ kind: 'folder', id: node.folder!.id, path: node.path });
                    }}
                  >
                    <Trash2 size={14} aria-hidden="true" /> Delete
                  </button>
                </div>
              )}
            </div>
            {isOpen && node.children.length > 0 && <ul className="fx-tree__list">{renderNodes(node.children, depth + 1)}</ul>}
          </li>
        );
      }

      const isActive = node.file.id === activeFileId;
      return (
        <li key={`f:${node.file.id}`} className="fx-tree__item">
          <div className={cn('fx-tree__row', isActive && 'is-active')} style={indent}>
            <span className="fx-tree__chevron fx-tree__chevron--empty" aria-hidden="true" />
            <button
              type="button"
              className="fx-tree__name"
              aria-current={isActive ? 'true' : undefined}
              onClick={() => onOpen(node.file.id)}
            >
              <FileText size={15} aria-hidden="true" />
              <span className="ws__file-path">{node.name}</span>
            </button>
            {canEdit && (
              <button
                type="button"
                className="fx-tree__more"
                aria-label={`Actions for file ${node.path}`}
                aria-haspopup="menu"
                aria-expanded={menu?.path === node.path ? true : undefined}
                onClick={() => openMenu({ path: node.path, kind: 'file', id: node.file.id })}
              >
                <MoreHorizontal size={14} aria-hidden="true" />
              </button>
            )}
            {menu?.path === node.path && menu.kind === 'file' && (
              <div className="fx-menu" role="menu" ref={menuRef}>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenu(null);
                    onRename({ kind: 'file', id: node.file.id, path: node.path });
                  }}
                >
                  <PencilLine size={14} aria-hidden="true" /> Rename
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="fx-menu__danger"
                  onClick={() => {
                    setMenu(null);
                    onDelete({ kind: 'file', id: node.file.id, path: node.path });
                  }}
                >
                  <Trash2 size={14} aria-hidden="true" /> Delete
                </button>
              </div>
            )}
          </div>
        </li>
      );
    });
  }

  return (
    <div className="fx-tree">
      <div className="ws__tree-head">
        <span>Files</span>
        {canEdit && (
          <span className="fx-tree__actions">
            <button type="button" className="fx-icon-btn" title="New file" aria-label="New file in project root" onClick={() => onNewFile('')}>
              <FilePlus2 size={14} aria-hidden="true" />
            </button>
            <button type="button" className="fx-icon-btn" title="New folder" aria-label="New folder in project root" onClick={() => onNewFolder('')}>
              <FolderPlus size={14} aria-hidden="true" />
            </button>
          </span>
        )}
      </div>
      {tree.length === 0 ? (
        <p className="ws__tree-empty">This project has no files yet.</p>
      ) : (
        <ul className="fx-tree__list fx-tree__list--root">{renderNodes(tree, 0)}</ul>
      )}
    </div>
  );
}
