import * as bt from '@babel/types'
import { Seen } from './seen'
import {
  MethodResult,
  ParserOptions,
  ParserResult,
  processTsType,
  PropsResult
} from '@mpxjs/vuese-parser'
import { getComments } from './jscomments'
import { ArrowFunctionExpression, FunctionDeclaration } from '@babel/types'
import {
  processPropValue,
} from './processProps'
import traverse, { NodePath } from '@babel/traverse'
import { processEmitCallExpression } from './parseJavascript'

export function parseSetupJavascript(
  ast: bt.File,
  seenEvent: Seen,
  options: ParserOptions,
  source = '',
  res?: ParserResult
): void {
  const {
    onMethod,
  } = options

  const eventNameMap = {}
  const exposedVariableName: string[] = []
  /**
   * 遍历ast 里body 第一层的所有节点，收集对外暴露method，defineProps
   */
  Array.from(ast.program.body).forEach(node => {
    switch (node.type) {
      case 'VariableDeclaration':
        const init = node.declarations[0]?.init
        if (bt.isCallExpression(init)) {
          // defineProps
          if (bt.isIdentifier(init.callee) && init.callee.name === 'defineProps') {
            processDefineProps(init.arguments[0], source, options)
          }
        }
        // 箭头函数
        else if (bt.isArrowFunctionExpression(init)) {
          const commentsRes = getComments(node)
          const argumentsDesc =
            commentsRes.arg || generateArgsDesc(init, options, source)
          const result: MethodResult = {
            name: (node.declarations[0].id as bt.Identifier).name,
            describe: commentsRes.default,
            argumentsDesc
          }
          onMethod && onMethod(result)
        }
        break
      case 'FunctionDeclaration': // 普通函数
        const commentsRes = getComments(node)
        const argumentsDesc = commentsRes.arg || generateArgsDesc(node, options, source)
        const result: MethodResult = {
          name: node.id?.name || '',
          describe: commentsRes.default,
          argumentsDesc
        }
        onMethod && onMethod(result)
        break
      case 'ExpressionStatement':
        // 从方法调用区分出来defineExpose
        const expression = node.expression

        if (bt.isCallExpression(expression)) {
          if (bt.isIdentifier(expression.callee) && expression.callee.name === 'defineExpose') {
            const arg0 = expression.arguments[0]
            if (bt.isObjectExpression(arg0)) {
              const exposed = arg0.properties
                .map(p => {
                  if (bt.isObjectProperty(p) && bt.isIdentifier(p.key)) {
                    return p.key.name
                  }
                  return null
                })
                .filter((name): name is string => !!name)
              exposedVariableName.push(...exposed)
            }
          }
          // defineProps
          else if (bt.isIdentifier(expression.callee) && expression.callee.name === 'defineProps') {
            const arg0 = expression.arguments[0]
            if (bt.isObjectExpression(arg0)) {
              processDefineProps(arg0, source, options)
            }
          }
        }
        break
      default:
        break
    }
  })

  // 遍历jsAst树，获取 triggerEvent
  traverse(ast, {
    CallExpression(path: NodePath<bt.CallExpression>) {
      const node = path.node
      if (
        bt.isMemberExpression(node.callee) &&
        bt.isIdentifier(node.callee.property) &&
        node.callee.property.name === 'triggerEvent'
      ) {
        const parentExpressionStatementNode = path.findParent(path =>
          bt.isExpressionStatement(path)
        )
        if (bt.isExpressionStatement(parentExpressionStatementNode)) {
          processEmitCallExpression(
            path,
            seenEvent,
            options,
            parentExpressionStatementNode,
            eventNameMap
          )
        }
      }
    }
  })

  // 遍历收集到的res，剔除掉不是defineExpose暴露的变量，triggerEvent除外
  for (const key in res) {
    if (key === 'events') continue
    res[key] = res[key].filter(item => exposedVariableName.includes(item.name))
    if (res[key].length === 0) {
      delete res[key]
    }
  }
}

function generateArgsDesc(
  node: FunctionDeclaration | ArrowFunctionExpression,
  options: ParserOptions,
  source = '',
): string[] {
  const argumentsDesc = node.params.map((p) => {
    const key = (p as any).name
    const type = processTsType(p as any, options, source)
    return type ? `${[key]}: ${type}` : `${key}`
  })
  return argumentsDesc
}

function processDefineProps(
  propValueNode: bt.Node,
  source: string,
  options: ParserOptions) {
  if (!bt.isObjectExpression(propValueNode)) return
  const { onTsType, onProp } = options
  const node = bt.file(bt.program([bt.expressionStatement(propValueNode)]), null, null)
  traverse(node, {
    ObjectProperty(propPath: NodePath<bt.ObjectProperty>) {
      // Guarantee that this is the prop definition
      if (propPath.parent === propValueNode) {
        const name = bt.isIdentifier(propPath.node.key)
          ? propPath.node.key.name
          : propPath.node.key.value
        const propValueNode = propPath.node.value
        const describe = getComments(propPath.node)
        const result: PropsResult = {
          name,
          type: null,
          describe: describe,
          version: describe.version,
          level: 0,
        }

        processPropValue(propValueNode, result, source, options)
        if (result.tsInfo && onTsType) {
          onTsType(result.tsInfo)
        }
        onProp && onProp(result)
      }

    }
  })
}
